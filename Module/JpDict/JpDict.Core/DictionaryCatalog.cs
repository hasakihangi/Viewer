using Microsoft.Data.Sqlite;

namespace JpDict;

public sealed record DictionaryInfo(string Id, string Name, bool Enabled);

public sealed record WordSpan(int Start, int Length, string Surface, string BaseForm, string Reading, string PartOfSpeech);

public sealed record LineWords(int Index, IReadOnlyList<WordSpan> Words);

public sealed record GlossEntry(string Expression, string Reading, string PartOfSpeech, IReadOnlyList<string> Meanings);

public sealed record GlossGroup(string Id, string Name, IReadOnlyList<GlossEntry> Entries);

public sealed record WordDetail(string Surface, string BaseForm, string Reading, IReadOnlyList<GlossGroup> Groups);

public sealed record EnableState(bool Ready, IReadOnlyList<string> Enabled);

/// <summary>
/// Opens one sqlite file per dictionary, on demand, and caches lookups and line analyses.
/// </summary>
public sealed class DictionaryCatalog : IDisposable
{
    private readonly string _directory;
    private readonly object _gate = new();
    private readonly List<LoadedDict> _open = [];
    private readonly Dictionary<string, List<WordEntry>> _merged = new(StringComparer.Ordinal);
    private readonly LruCache<List<WordSpan>> _lines = new(2048);
    private readonly Dictionary<string, (long LastWriteTicks, string Title)> _titleCache = new(StringComparer.OrdinalIgnoreCase);
    private LyricAnalyzer? _analyzer;

    public DictionaryCatalog(string directory)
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

    public EnableState SetEnabled(IReadOnlyList<string> ids)
    {
        lock (_gate)
        {
            var known = Scan().Select(item => item.Id).ToHashSet(StringComparer.OrdinalIgnoreCase);
            var want = new List<string>();
            foreach (var id in ids)
            {
                if (!SafeId(id) || !known.Contains(id))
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
                    _open.Add(new LoadedDict(id, ReadTitle(path, id), path));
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
                    spans = _analyzer.AnalyzeSpans(line.Text, WordExists).ToList();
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

    private IReadOnlyList<WordEntry> LookupMerged(string word, string? reading)
    {
        if (string.IsNullOrWhiteSpace(word))
            return [];
        string key = word + "\n" + (reading ?? "");
        if (_merged.TryGetValue(key, out var hit))
            return hit;

        var list = new List<WordEntry>();
        foreach (var dict in _open)
            list.AddRange(dict.Find(word, reading ?? ""));
        if (_merged.Count > 20000)
            _merged.Clear();
        _merged[key] = list;
        return list;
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
                hits.Select(entry => new GlossEntry(
                    entry.Expression,
                    entry.Reading,
                    entry.PartOfSpeech,
                    entry.Meanings.Take(8).ToList())).ToList()));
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
            list.Add(new DictionaryInfo(id, ReadTitle(file, id), enabled));
        }

        list.Sort((a, b) =>
        {
            int cmp = string.Compare(a.Name, b.Name, StringComparison.OrdinalIgnoreCase);
            return cmp != 0 ? cmp : string.Compare(a.Id, b.Id, StringComparison.OrdinalIgnoreCase);
        });
        return list;
    }

    private string ReadTitle(string dbPath, string fallbackId)
    {
        try
        {
            long ticks = File.GetLastWriteTimeUtc(dbPath).Ticks;
            if (_titleCache.TryGetValue(dbPath, out var cached) && cached.LastWriteTicks == ticks)
                return cached.Title;

            string title = fallbackId;
            using (var conn = new SqliteConnection($"Data Source={dbPath};Mode=ReadOnly;Pooling=False"))
            {
                conn.Open();
                using var check = conn.CreateCommand();
                check.CommandText = "SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta' LIMIT 1;";
                if (check.ExecuteScalar() is not null)
                {
                    using var cmd = conn.CreateCommand();
                    cmd.CommandText = "SELECT value FROM meta WHERE key = 'title' LIMIT 1;";
                    if (cmd.ExecuteScalar() is string value && !string.IsNullOrWhiteSpace(value))
                        title = value.Trim();
                }
            }

            _titleCache[dbPath] = (ticks, title);
            return title;
        }
        catch
        {
            return fallbackId;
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
        private readonly Dictionary<string, List<WordEntry>> _cache = new(StringComparer.Ordinal);
        private readonly Dictionary<string, bool> _existsCache = new(StringComparer.Ordinal);

        public string Id { get; }
        public string Name { get; }

        public LoadedDict(string id, string name, string path)
        {
            Id = id;
            Name = name;
            _conn = new SqliteConnection($"Data Source={path};Mode=ReadOnly;Pooling=False");
            _conn.Open();
            _cmd = _conn.CreateCommand();
            _cmd.CommandText = """
                SELECT expression, reading, pos, meanings_json, source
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
                var meanings = System.Text.Json.JsonSerializer.Deserialize<List<string>>(reader.GetString(3)) ?? [];
                list.Add(new WordEntry(reader.GetString(0), reader.GetString(1), reader.GetString(2), meanings, reader.GetString(4)));
            }

            if (_cache.Count > 12000)
                _cache.Clear();
            _cache[key] = list;
            return list;
        }

        public void Dispose()
        {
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
