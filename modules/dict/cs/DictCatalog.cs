using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Dict;

/// <summary>
/// Opens one sqlite file per dictionary, on demand, and caches lookups and line analyses.
/// </summary>
public sealed class DictCatalog : IDisposable
{
    private static readonly IReadOnlyList<string> LegacyCapabilities = ["pos", "examples", "refs"];

    private sealed record CachedMeta(long LastWriteTicks, string Title, string Format, IReadOnlyList<string> Capabilities);

    private readonly string _directory;
    private readonly object _gate = new();
    private readonly List<LoadedDict> _open = [];
    private readonly Dictionary<string, List<WordEntry>> _merged = new(StringComparer.Ordinal);
    private readonly LruCache<List<WordSpan>> _lines = new(2048);
    private readonly Dictionary<string, CachedMeta> _metaCache = new(StringComparer.OrdinalIgnoreCase);
    private LyricAnalyzer? _analyzer;

    public DictCatalog(string directory)
    {
        _directory = directory;
    }

    public bool IsReady
    {
        get
        {
            lock (_gate)
                return _analyzer != null && _open.Count > 0;
        }
    }

    public IReadOnlyList<DictionaryInfo> List()
    {
        lock (_gate)
            return Scan();
    }

    public void Invalidate(string id)
    {
        if (!SafeId(id))
            return;
        lock (_gate)
        {
            string path = Path.Combine(_directory, id + ".db");
            _metaCache.Remove(path);
        }
    }

    public EnableState SetEnabled(IReadOnlyList<string> ids)
    {
        lock (_gate)
        {
            var known = Scan().ToDictionary(item => item.Id, StringComparer.OrdinalIgnoreCase);
            var want = new List<string>();
            foreach (var id in ids)
            {
                if (!SafeId(id) || !known.ContainsKey(id))
                    continue;
                if (want.Any(item => string.Equals(item, id, StringComparison.OrdinalIgnoreCase)))
                    continue;
                want.Add(id);
            }

            var changed = want.Count != _open.Count
                || want.Any(id => _open.All(dict => !string.Equals(dict.Id, id, StringComparison.OrdinalIgnoreCase)));
            if (changed)
            {
                for (int i = _open.Count - 1; i >= 0; i--)
                {
                    if (want.Any(id => string.Equals(id, _open[i].Id, StringComparison.OrdinalIgnoreCase)))
                        continue;
                    _open[i].Dispose();
                    _open.RemoveAt(i);
                }

                foreach (var id in want)
                {
                    if (_open.Any(dict => string.Equals(dict.Id, id, StringComparison.OrdinalIgnoreCase)))
                        continue;
                    string path = Path.Combine(_directory, id + ".db");
                    var meta = ReadMeta(path, id);
                    _open.Add(new LoadedDict(id, meta.Title, meta.Format, path));
                }

                _open.Sort((a, b) =>
                {
                    int ia = want.FindIndex(id => string.Equals(id, a.Id, StringComparison.OrdinalIgnoreCase));
                    int ib = want.FindIndex(id => string.Equals(id, b.Id, StringComparison.OrdinalIgnoreCase));
                    return ia.CompareTo(ib);
                });
                _merged.Clear();
                _lines.Clear();
            }

            if (want.Count > 0)
                _analyzer ??= new LyricAnalyzer();

            return new EnableState(_analyzer != null && _open.Count > 0, want);
        }
    }

    public IReadOnlyList<LineWords> Analyze(IReadOnlyList<(int Index, string Text)> lines)
    {
        lock (_gate)
        {
            var result = new List<LineWords>(lines.Count);
            if (_analyzer == null || _open.Count == 0)
            {
                foreach (var line in lines)
                    result.Add(new LineWords(line.Index, []));
                return result;
            }

            foreach (var line in lines)
            {
                if (string.IsNullOrWhiteSpace(line.Text))
                {
                    result.Add(new LineWords(line.Index, []));
                    continue;
                }

                if (!_lines.TryGet(line.Text, out var spans))
                {
                    spans = _analyzer.AnalyzeSpans(line.Text, WordExists, LookupPrimaryReading).ToList();
                    _lines.Set(line.Text, spans);
                }

                result.Add(new LineWords(line.Index, spans));
            }

            return result;
        }
    }

    public WordDetail LookupDetail(string surface, string baseForm, string reading)
    {
        lock (_gate)
        {
            var groups = GroupsFor(baseForm, reading);
            if (groups.Count == 0 && !string.Equals(surface, baseForm, StringComparison.Ordinal))
                groups = GroupsFor(surface, reading);
            if (groups.Count == 0 && !string.IsNullOrWhiteSpace(surface))
            {
                foreach (var candidate in Deinflector.Candidates(surface))
                {
                    groups = GroupsFor(candidate, "");
                    if (groups.Count > 0)
                        break;
                }
            }
            return new WordDetail(surface ?? "", baseForm ?? "", reading ?? "", groups);
        }
    }

    public void Dispose()
    {
        lock (_gate)
        {
            foreach (var dict in _open)
                dict.Dispose();
            _open.Clear();
            _analyzer?.Dispose();
            _analyzer = null;
        }
    }

    private bool WordExists(string word)
    {
        if (string.IsNullOrWhiteSpace(word))
            return false;
        foreach (var dict in _open)
        {
            if (dict.Exists(word))
                return true;
        }
        return false;
    }

    private string? LookupPrimaryReading(string word)
    {
        if (string.IsNullOrWhiteSpace(word))
            return null;
        foreach (var dict in _open)
        {
            var reading = dict.PrimaryReading(word);
            if (!string.IsNullOrEmpty(reading))
                return reading;
        }
        return null;
    }

    private List<GlossGroup> GroupsFor(string? word, string? reading)
    {
        var groups = new List<GlossGroup>();
        if (string.IsNullOrWhiteSpace(word))
            return groups;

        foreach (var dict in _open)
        {
            var hits = dict.Find(word, reading ?? "");
            if (hits.Count == 0)
                continue;
            groups.Add(new GlossGroup(
                dict.Id,
                dict.Name,
                dict.Format,
                hits.Select(entry => new GlossEntry(
                    entry.Expression,
                    entry.Reading,
                    entry.PartOfSpeech,
                    entry.Meanings.Take(32).ToList(),
                    entry.ExtraJson)).ToList()));
        }

        return groups;
    }

    private List<DictionaryInfo> Scan()
    {
        var list = new List<DictionaryInfo>();
        if (!Directory.Exists(_directory))
            return list;

        foreach (var file in Directory.EnumerateFiles(_directory, "*.db"))
        {
            var id = Path.GetFileNameWithoutExtension(file);
            if (!SafeId(id))
                continue;
            bool enabled = _open.Any(dict => string.Equals(dict.Id, id, StringComparison.OrdinalIgnoreCase));
            var meta = ReadMeta(file, id);
            list.Add(new DictionaryInfo(id, meta.Title, enabled, meta.Format, meta.Capabilities));
        }

        list.Sort((a, b) =>
        {
            int cmp = string.Compare(a.Name, b.Name, StringComparison.OrdinalIgnoreCase);
            return cmp != 0 ? cmp : string.Compare(a.Id, b.Id, StringComparison.OrdinalIgnoreCase);
        });
        return list;
    }

    private CachedMeta ReadMeta(string dbPath, string fallbackId)
    {
        try
        {
            long ticks = File.GetLastWriteTimeUtc(dbPath).Ticks;
            if (_metaCache.TryGetValue(dbPath, out var cached) && cached.LastWriteTicks == ticks)
                return cached;

            string title = fallbackId;
            string format = "legacy";
            IReadOnlyList<string> capabilities = LegacyCapabilities;

            using (var conn = new SqliteConnection($"Data Source={dbPath};Mode=ReadOnly;Pooling=False"))
            {
                conn.Open();
                using var check = conn.CreateCommand();
                check.CommandText = "SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta' LIMIT 1;";
                if (check.ExecuteScalar() is not null)
                {
                    using var cmd = conn.CreateCommand();
                    cmd.CommandText = "SELECT key, value FROM meta WHERE key IN ('title', 'format', 'capabilities');";
                    using var reader = cmd.ExecuteReader();
                    while (reader.Read())
                    {
                        string k = reader.GetString(0);
                        string v = reader.GetString(1);
                        if (k == "title" && !string.IsNullOrWhiteSpace(v))
                            title = v.Trim();
                        else if (k == "format" && !string.IsNullOrWhiteSpace(v))
                            format = v.Trim();
                        else if (k == "capabilities" && !string.IsNullOrWhiteSpace(v))
                        {
                            try
                            {
                                var parsed = JsonSerializer.Deserialize<List<string>>(v);
                                if (parsed != null)
                                    capabilities = parsed;
                            }
                            catch { }
                        }
                    }
                }
            }

            var result = new CachedMeta(ticks, title, format, capabilities);
            _metaCache[dbPath] = result;
            return result;
        }
        catch
        {
            return new CachedMeta(0, fallbackId, "legacy", LegacyCapabilities);
        }
    }

    private static bool SafeId(string? id)
    {
        if (string.IsNullOrWhiteSpace(id) || id.Length > 80)
            return false;
        foreach (var ch in id)
        {
            if (char.IsAsciiLetterOrDigit(ch) || ch is '.' or '_' or '-')
                continue;
            return false;
        }
        return true;
    }

    private sealed class LoadedDict : IDisposable
    {
        private readonly SqliteConnection _conn;
        private readonly SqliteCommand _cmd;
        private readonly SqliteParameter _word;
        private readonly SqliteParameter _reading;
        private readonly SqliteCommand _existsCmd;
        private readonly SqliteParameter _existsWord;
        private readonly SqliteCommand _readingCmd;
        private readonly SqliteParameter _readingWord;
        private readonly Dictionary<string, List<WordEntry>> _cache = new(StringComparer.Ordinal);
        private readonly Dictionary<string, bool> _existsCache = new(StringComparer.Ordinal);
        private readonly Dictionary<string, string?> _readingCache = new(StringComparer.Ordinal);

        public string Id { get; }
        public string Name { get; }
        public string Format { get; }

        public LoadedDict(string id, string name, string format, string path)
        {
            Id = id;
            Name = name;
            Format = format;
            _conn = new SqliteConnection($"Data Source={path};Mode=ReadOnly;Pooling=False");
            _conn.Open();

            bool hasExtraColumn = HasColumn(_conn, "entries", "extra_json");
            string extraSelect = hasExtraColumn ? "extra_json" : "NULL";

            _cmd = _conn.CreateCommand();
            _cmd.CommandText = $"""
                SELECT expression, reading, pos, meanings_json, source, {extraSelect}
                FROM entries
                WHERE expression = $word OR reading = $word
                ORDER BY
                    CASE WHEN expression = $word AND reading = $reading THEN 0
                         WHEN expression = $word THEN 1
                         ELSE 2 END,
                    id ASC
                LIMIT 4;
                """;
            _word = _cmd.Parameters.Add("$word", SqliteType.Text);
            _reading = _cmd.Parameters.Add("$reading", SqliteType.Text);

            _existsCmd = _conn.CreateCommand();
            _existsCmd.CommandText = """
                SELECT 1
                FROM entries
                WHERE expression = $word OR reading = $word
                LIMIT 1;
                """;
            _existsWord = _existsCmd.Parameters.Add("$word", SqliteType.Text);

            _readingCmd = _conn.CreateCommand();
            _readingCmd.CommandText = """
                SELECT reading
                FROM entries
                WHERE expression = $word AND reading <> ''
                ORDER BY id ASC
                LIMIT 1;
                """;
            _readingWord = _readingCmd.Parameters.Add("$word", SqliteType.Text);
        }

        private static bool HasColumn(SqliteConnection conn, string table, string column)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = $"PRAGMA table_info({table});";
            using var reader = cmd.ExecuteReader();
            while (reader.Read())
            {
                if (string.Equals(reader.GetString(1), column, StringComparison.OrdinalIgnoreCase))
                    return true;
            }
            return false;
        }

        public string? PrimaryReading(string word)
        {
            if (string.IsNullOrWhiteSpace(word))
                return null;
            if (_readingCache.TryGetValue(word, out var hit))
                return hit;

            _readingWord.Value = word;
            string? reading = _readingCmd.ExecuteScalar() as string;
            if (string.IsNullOrWhiteSpace(reading))
                reading = null;
            if (_readingCache.Count > 20000)
                _readingCache.Clear();
            _readingCache[word] = reading;
            return reading;
        }

        public bool Exists(string word)
        {
            if (string.IsNullOrWhiteSpace(word))
                return false;
            if (_existsCache.TryGetValue(word, out bool hit))
                return hit;

            _existsWord.Value = word;
            bool exists = _existsCmd.ExecuteScalar() is not null;
            if (_existsCache.Count > 40000)
                _existsCache.Clear();
            _existsCache[word] = exists;
            return exists;
        }

        public List<WordEntry> Find(string word, string reading)
        {
            string normalized = KanaUtil.KatakanaToHiragana(reading);
            string key = word + "\n" + normalized;
            if (_cache.TryGetValue(key, out var hit))
                return hit;

            _word.Value = word;
            _reading.Value = normalized;
            var list = new List<WordEntry>();
            using var reader = _cmd.ExecuteReader();
            while (reader.Read())
            {
                var meanings = JsonSerializer.Deserialize<List<string>>(reader.GetString(3)) ?? [];
                string? extraJson = reader.IsDBNull(5) ? null : reader.GetString(5);
                list.Add(new WordEntry(reader.GetString(0), reader.GetString(1), reader.GetString(2), meanings, reader.GetString(4), extraJson));
            }

            if (_cache.Count > 12000)
                _cache.Clear();
            _cache[key] = list;
            return list;
        }

        public void Dispose()
        {
            _readingCmd.Dispose();
            _existsCmd.Dispose();
            _cmd.Dispose();
            _conn.Dispose();
        }
    }

    private sealed class LruCache<T>
    {
        private readonly int _capacity;
        private readonly Dictionary<string, LinkedListNode<Entry>> _map = new(StringComparer.Ordinal);
        private readonly LinkedList<Entry> _order = new();

        public LruCache(int capacity) => _capacity = Math.Max(1, capacity);

        public bool TryGet(string key, out T value)
        {
            if (_map.TryGetValue(key, out var node))
            {
                _order.Remove(node);
                _order.AddFirst(node);
                value = node.Value.Value;
                return true;
            }

            value = default!;
            return false;
        }

        public void Set(string key, T value)
        {
            if (_map.TryGetValue(key, out var existing))
            {
                existing.Value = new Entry(key, value);
                _order.Remove(existing);
                _order.AddFirst(existing);
                return;
            }

            var node = new LinkedListNode<Entry>(new Entry(key, value));
            _order.AddFirst(node);
            _map[key] = node;
            if (_map.Count <= _capacity || _order.Last is not { } last)
                return;
            _order.RemoveLast();
            _map.Remove(last.Value.Key);
        }

        public void Clear()
        {
            _map.Clear();
            _order.Clear();
        }

        private sealed class Entry
        {
            public Entry(string key, T value)
            {
                Key = key;
                Value = value;
            }

            public string Key { get; }
            public T Value { get; }
        }
    }
}
