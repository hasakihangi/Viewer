using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace JpDict;

public sealed record DictionaryBuildResult(string Id, string Title, int EntryCount);

public sealed class DictionaryStore : IDisposable
{
    private readonly SqliteConnection _conn;

    public string DbPath { get; }

    public DictionaryStore(string dbPath)
    {
        DbPath = Path.GetFullPath(dbPath);
        Directory.CreateDirectory(Path.GetDirectoryName(DbPath)!);

        _conn = new SqliteConnection($"Data Source={DbPath}");
        _conn.Open();
        EnsureSchema();
    }

    private void EnsureSchema()
    {
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = """
            CREATE TABLE IF NOT EXISTS entries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                expression TEXT NOT NULL,
                reading TEXT NOT NULL,
                pos TEXT NOT NULL,
                meanings_json TEXT NOT NULL,
                source TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_entries_expression ON entries(expression);
            CREATE INDEX IF NOT EXISTS idx_entries_reading ON entries(reading);
            CREATE TABLE IF NOT EXISTS meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            """;
        cmd.ExecuteNonQuery();
    }

    public void SetMeta(string key, string value)
    {
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = """
            INSERT INTO meta (key, value) VALUES ($key, $value)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value;
            """;
        cmd.Parameters.AddWithValue("$key", key);
        cmd.Parameters.AddWithValue("$value", value);
        cmd.ExecuteNonQuery();
    }

    public string? GetMeta(string key)
    {
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = "SELECT value FROM meta WHERE key = $key LIMIT 1;";
        cmd.Parameters.AddWithValue("$key", key);
        return cmd.ExecuteScalar() as string;
    }

    public long CountEntries()
    {
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = "SELECT COUNT(*) FROM entries;";
        return (long)(cmd.ExecuteScalar() ?? 0L);
    }

    public void ClearSource(string source)
    {
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = "DELETE FROM entries WHERE source = $source;";
        cmd.Parameters.AddWithValue("$source", source);
        cmd.ExecuteNonQuery();
    }

    public int InsertBatch(IEnumerable<WordEntry> entries)
    {
        int count = 0;
        using var tx = _conn.BeginTransaction();
        using var cmd = _conn.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = """
            INSERT INTO entries (expression, reading, pos, meanings_json, source)
            VALUES ($expr, $reading, $pos, $meanings, $source);
            """;

        var pExpr = cmd.Parameters.Add("$expr", SqliteType.Text);
        var pReading = cmd.Parameters.Add("$reading", SqliteType.Text);
        var pPos = cmd.Parameters.Add("$pos", SqliteType.Text);
        var pMeanings = cmd.Parameters.Add("$meanings", SqliteType.Text);
        var pSource = cmd.Parameters.Add("$source", SqliteType.Text);

        foreach (var e in entries)
        {
            pExpr.Value = e.Expression;
            pReading.Value = e.Reading;
            pPos.Value = e.PartOfSpeech;
            pMeanings.Value = JsonSerializer.Serialize(e.Meanings);
            pSource.Value = e.Source;
            cmd.ExecuteNonQuery();
            count++;
        }

        tx.Commit();
        return count;
    }

    public IReadOnlyList<string> ListSources()
    {
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = "SELECT source, COUNT(*) FROM entries GROUP BY source ORDER BY source;";
        using var reader = cmd.ExecuteReader();
        var sources = new List<string>();
        while (reader.Read())
            sources.Add($"{reader.GetString(0)} ({reader.GetInt64(1)})");
        return sources;
    }

    public IReadOnlyList<WordEntry> Lookup(string word, string? readingHiragana = null, string? source = null, int limit = 8)
    {
        if (string.IsNullOrWhiteSpace(word))
            return Array.Empty<WordEntry>();

        string normalizedReading = KanaUtil.KatakanaToHiragana(readingHiragana);
        var results = new List<WordEntry>();

        using var cmd = _conn.CreateCommand();
        string sourceFilter = string.IsNullOrWhiteSpace(source) ? "" : " AND source = $source";
        cmd.CommandText = $"""
            SELECT expression, reading, pos, meanings_json, source
            FROM entries
            WHERE (expression = $word OR reading = $word){sourceFilter}
            ORDER BY
                CASE WHEN expression = $word AND reading = $reading THEN 0
                     WHEN expression = $word THEN 1
                     ELSE 2 END,
                id ASC
            LIMIT $limit;
            """;
        cmd.Parameters.AddWithValue("$word", word);
        cmd.Parameters.AddWithValue("$reading", normalizedReading);
        cmd.Parameters.AddWithValue("$limit", limit);
        if (sourceFilter.Length > 0)
            cmd.Parameters.AddWithValue("$source", source);

        using var reader = cmd.ExecuteReader();
        while (reader.Read())
        {
            string expr = reader.GetString(0);
            string reading = reader.GetString(1);
            string pos = reader.GetString(2);
            string meaningsJson = reader.GetString(3);
            string entrySource = reader.GetString(4);

            var meanings = JsonSerializer.Deserialize<List<string>>(meaningsJson) ?? new List<string>();
            results.Add(new WordEntry(expr, reading, pos, meanings, entrySource));
        }

        return results;
    }

    /// <summary>
    /// Import a Yomitan / Yomichan zip dictionary (containing term_bank_*.json).
    /// </summary>
    public int ImportYomitanZip(string zipPath, string? sourceName = null)
    {
        string source = sourceName ?? Path.GetFileNameWithoutExtension(zipPath);
        ClearSource(source);

        var batch = new List<WordEntry>(4096);
        int total = 0;

        using var archive = ZipFile.OpenRead(zipPath);
        foreach (var entry in archive.Entries)
        {
            if (!entry.Name.StartsWith("term_bank_", StringComparison.OrdinalIgnoreCase) ||
                !entry.Name.EndsWith(".json", StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            using var stream = entry.Open();
            using var doc = JsonDocument.Parse(stream);
            if (doc.RootElement.ValueKind != JsonValueKind.Array)
                continue;

            foreach (var item in doc.RootElement.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Array || item.GetArrayLength() < 6)
                    continue;

                string expr = item[0].GetString() ?? string.Empty;
                string reading = KanaUtil.KatakanaToHiragana(item[1].GetString());
                string pos = item[2].GetString() ?? string.Empty;
                var meanings = ExtractYomitanMeanings(item[5]);

                if (string.IsNullOrWhiteSpace(expr) || meanings.Count == 0)
                    continue;

                if (string.IsNullOrWhiteSpace(reading))
                    reading = KanaUtil.KatakanaToHiragana(expr);

                batch.Add(new WordEntry(expr, reading, pos, meanings, source));
                if (batch.Count >= 4096)
                {
                    total += InsertBatch(batch);
                    batch.Clear();
                }
            }
        }

        if (batch.Count > 0)
            total += InsertBatch(batch);

        return total;
    }


    /// <summary>
    /// Import a jmdict-simplified JSON file, or a zip that contains one
    /// (e.g. jmdict-eng-*.json.zip from the GitHub release).
    /// </summary>
    public int ImportJmDictSimplifiedJson(string path, string? sourceName = null)
    {
        if (path.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
        {
            using var archive = ZipFile.OpenRead(path);
            var entry = archive.Entries.FirstOrDefault(e =>
                e.Name.EndsWith(".json", StringComparison.OrdinalIgnoreCase));
            if (entry is null)
                throw new InvalidDataException($"压缩包里没有找到 .json 文件: {path}");

            string source = sourceName ?? Path.GetFileNameWithoutExtension(entry.Name);
            using var stream = entry.Open();
            return ImportJmDictSimplified(stream, source);
        }

        string jsonSource = sourceName ?? Path.GetFileNameWithoutExtension(path);
        using var file = File.OpenRead(path);
        return ImportJmDictSimplified(file, jsonSource);
    }

    private int ImportJmDictSimplified(Stream stream, string source)
    {
        ClearSource(source);

        using var doc = JsonDocument.Parse(stream);
        if (!doc.RootElement.TryGetProperty("words", out var words) || words.ValueKind != JsonValueKind.Array)
            throw new InvalidDataException($"JSON 里没有 words 数组（来源 {source}）。");

        var batch = new List<WordEntry>(4096);
        int total = 0;

        foreach (var word in words.EnumerateArray())
        {
            var kanjiList = new List<string>();
            if (word.TryGetProperty("kanji", out var kanjiEl) && kanjiEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var k in kanjiEl.EnumerateArray())
                {
                    if (k.TryGetProperty("text", out var t) && t.GetString() is { Length: > 0 } s)
                        kanjiList.Add(s);
                }
            }

            var kanaList = new List<string>();
            if (word.TryGetProperty("kana", out var kanaEl) && kanaEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var k in kanaEl.EnumerateArray())
                {
                    if (k.TryGetProperty("text", out var t) && t.GetString() is { Length: > 0 } s)
                        kanaList.Add(KanaUtil.KatakanaToHiragana(s));
                }
            }

            var meanings = new List<string>();
            var posSet = new HashSet<string>();
            if (word.TryGetProperty("sense", out var senseEl) && senseEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var sense in senseEl.EnumerateArray())
                {
                    if (sense.TryGetProperty("partOfSpeech", out var posEl) && posEl.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var p in posEl.EnumerateArray())
                        {
                            if (p.GetString() is { Length: > 0 } ps)
                                posSet.Add(ps);
                        }
                    }

                    if (sense.TryGetProperty("gloss", out var glossEl) && glossEl.ValueKind == JsonValueKind.Array)
                    {
                        var glosses = new List<string>();
                        foreach (var g in glossEl.EnumerateArray())
                        {
                            if (g.TryGetProperty("text", out var gt) && gt.GetString() is { Length: > 0 } gs)
                                glosses.Add(gs);
                        }
                        if (glosses.Count > 0)
                            meanings.Add(string.Join("; ", glosses));
                    }
                }
            }

            if (meanings.Count == 0)
                continue;

            string primaryReading = kanaList.Count > 0 ? kanaList[0] : string.Empty;
            string posStr = string.Join(", ", posSet);

            var expressions = kanjiList.Count > 0 ? kanjiList : kanaList;
            foreach (var expr in expressions.Distinct())
            {
                batch.Add(new WordEntry(expr, primaryReading, posStr, meanings, source));
                if (batch.Count >= 4096)
                {
                    total += InsertBatch(batch);
                    batch.Clear();
                }
            }
        }

        if (batch.Count > 0)
            total += InsertBatch(batch);

        return total;
    }

    public static string ResolveTargetId(string sourcePath, string? preferredId = null)
    {
        string raw = preferredId ?? "";
        if (string.IsNullOrWhiteSpace(raw))
        {
            string name = Path.GetFileName(sourcePath);
            if (name.EndsWith(".json.zip", StringComparison.OrdinalIgnoreCase))
                raw = name[..^".json.zip".Length];
            else
                raw = Path.GetFileNameWithoutExtension(name);
        }

        return SanitizeId(raw);
    }

    public static DictionaryBuildResult BuildFromRawFile(string sourcePath, string destDir, string? preferredId = null)
    {
        string fullSource = Path.GetFullPath(sourcePath);
        if (!File.Exists(fullSource))
            throw new FileNotFoundException("词典文件不存在", fullSource);

        Directory.CreateDirectory(destDir);
        string id = ResolveTargetId(fullSource, preferredId);
        string destPath = Path.Combine(destDir, id + ".db");
        string tmpPath = destPath + ".tmp";
        if (File.Exists(tmpPath))
            File.Delete(tmpPath);

        try
        {
            string ext = Path.GetExtension(fullSource);
            if (ext.Equals(".db", StringComparison.OrdinalIgnoreCase))
                return CopyExistingDb(fullSource, tmpPath, destPath, id);

            string title;
            int count;
            using (var conn = new SqliteConnection($"Data Source={tmpPath};Pooling=False"))
            {
                conn.Open();
                using (var pragma = conn.CreateCommand())
                {
                    pragma.CommandText = "PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA temp_store=MEMORY;";
                    pragma.ExecuteNonQuery();
                }

                using (var schema = conn.CreateCommand())
                {
                    schema.CommandText = """
                        CREATE TABLE entries (
                            id INTEGER PRIMARY KEY AUTOINCREMENT,
                            expression TEXT NOT NULL,
                            reading TEXT NOT NULL,
                            pos TEXT NOT NULL,
                            meanings_json TEXT NOT NULL,
                            source TEXT NOT NULL
                        );
                        CREATE TABLE meta (
                            key TEXT PRIMARY KEY,
                            value TEXT NOT NULL
                        );
                        """;
                    schema.ExecuteNonQuery();
                }

                if (ext.Equals(".zip", StringComparison.OrdinalIgnoreCase))
                {
                    using var archive = ZipFile.OpenRead(fullSource);
                    bool hasTermBank = archive.Entries.Any(e =>
                        e.Name.StartsWith("term_bank_", StringComparison.OrdinalIgnoreCase) &&
                        e.Name.EndsWith(".json", StringComparison.OrdinalIgnoreCase));
                    if (hasTermBank)
                    {
                        title = ReadYomitanTitle(archive) ?? Path.GetFileNameWithoutExtension(fullSource);
                        count = ImportYomitanArchive(conn, archive, title);
                    }
                    else
                    {
                        var jsonEntry = archive.Entries.FirstOrDefault(e =>
                            e.Name.EndsWith(".json", StringComparison.OrdinalIgnoreCase));
                        if (jsonEntry is null)
                            throw new InvalidDataException($"压缩包里没有受支持的词典文件: {Path.GetFileName(fullSource)}");
                        title = Path.GetFileNameWithoutExtension(jsonEntry.Name);
                        using var stream = jsonEntry.Open();
                        count = ImportJmDictStream(conn, stream, title);
                    }
                }
                else if (ext.Equals(".json", StringComparison.OrdinalIgnoreCase))
                {
                    title = Path.GetFileNameWithoutExtension(fullSource);
                    using var stream = File.OpenRead(fullSource);
                    count = ImportJmDictStream(conn, stream, title);
                }
                else
                {
                    throw new InvalidDataException($"不支持的词典文件格式: {ext}");
                }

                if (count == 0)
                    throw new InvalidDataException($"词典中没有可导入的词条: {Path.GetFileName(fullSource)}");

                using (var index = conn.CreateCommand())
                {
                    index.CommandText = """
                        CREATE INDEX idx_entries_expression ON entries(expression);
                        CREATE INDEX idx_entries_reading ON entries(reading);
                        """;
                    index.ExecuteNonQuery();
                }

                WriteMeta(conn, "title", title);
                WriteMeta(conn, "source_file", Path.GetFileName(fullSource));
                WriteMeta(conn, "built_at", DateTimeOffset.UtcNow.ToString("O"));
            }

            File.Move(tmpPath, destPath, overwrite: true);
            return new DictionaryBuildResult(id, title, count);
        }
        catch
        {
            try
            {
                if (File.Exists(tmpPath))
                    File.Delete(tmpPath);
            }
            catch
            {
                // Best effort cleanup for temp db.
            }
            throw;
        }
    }

    private static DictionaryBuildResult CopyExistingDb(string sourcePath, string tmpPath, string destPath, string id)
    {
        File.Copy(sourcePath, tmpPath, overwrite: true);
        string title;
        int count;
        using (var conn = new SqliteConnection($"Data Source={tmpPath};Pooling=False"))
        {
            conn.Open();
            using (var check = conn.CreateCommand())
            {
                check.CommandText = "SELECT 1 FROM sqlite_master WHERE type='table' AND name='entries' LIMIT 1;";
                if (check.ExecuteScalar() is null)
                    throw new InvalidDataException($"无效的词典数据库（缺少 entries 表）: {Path.GetFileName(sourcePath)}");
            }

            using (var countCmd = conn.CreateCommand())
            {
                countCmd.CommandText = "SELECT COUNT(*) FROM entries;";
                count = Convert.ToInt32(countCmd.ExecuteScalar() ?? 0);
            }

            using (var ensureMeta = conn.CreateCommand())
            {
                ensureMeta.CommandText = """
                    CREATE TABLE IF NOT EXISTS meta (
                        key TEXT PRIMARY KEY,
                        value TEXT NOT NULL
                    );
                    """;
                ensureMeta.ExecuteNonQuery();
            }

            using var getTitle = conn.CreateCommand();
            getTitle.CommandText = "SELECT value FROM meta WHERE key = 'title' LIMIT 1;";
            var existingTitle = getTitle.ExecuteScalar() as string;
            if (!string.IsNullOrWhiteSpace(existingTitle))
            {
                title = existingTitle.Trim();
            }
            else
            {
                title = Path.GetFileNameWithoutExtension(sourcePath);
                WriteMeta(conn, "title", title);
            }
        }

        File.Move(tmpPath, destPath, overwrite: true);
        return new DictionaryBuildResult(id, title, count);
    }

    private static string? ReadYomitanTitle(ZipArchive archive)
    {
        var index = archive.Entries.FirstOrDefault(e => e.Name.Equals("index.json", StringComparison.OrdinalIgnoreCase));
        if (index is null)
            return null;
        try
        {
            using var stream = index.Open();
            using var doc = JsonDocument.Parse(stream);
            if (doc.RootElement.TryGetProperty("title", out var titleEl) && titleEl.ValueKind == JsonValueKind.String)
            {
                string? title = titleEl.GetString()?.Trim();
                if (!string.IsNullOrEmpty(title))
                    return title;
            }
        }
        catch
        {
            // Fall back to file name if index.json cannot be parsed.
        }
        return null;
    }

    private static int ImportYomitanArchive(SqliteConnection conn, ZipArchive archive, string source)
    {
        var batch = new List<WordEntry>(4096);
        int total = 0;

        foreach (var entry in archive.Entries)
        {
            if (!entry.Name.StartsWith("term_bank_", StringComparison.OrdinalIgnoreCase) ||
                !entry.Name.EndsWith(".json", StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            using var stream = entry.Open();
            using var doc = JsonDocument.Parse(stream);
            if (doc.RootElement.ValueKind != JsonValueKind.Array)
                continue;

            foreach (var item in doc.RootElement.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Array || item.GetArrayLength() < 6)
                    continue;

                string expr = item[0].GetString() ?? string.Empty;
                string reading = KanaUtil.KatakanaToHiragana(item[1].GetString());
                string pos = item[2].GetString() ?? string.Empty;
                var meanings = ExtractYomitanMeanings(item[5]);

                if (string.IsNullOrWhiteSpace(expr) || meanings.Count == 0)
                    continue;

                if (string.IsNullOrWhiteSpace(reading))
                    reading = KanaUtil.KatakanaToHiragana(expr);

                batch.Add(new WordEntry(expr, reading, pos, meanings, source));
                if (batch.Count >= 4096)
                {
                    total += InsertBatchOnConnection(conn, batch);
                    batch.Clear();
                }
            }
        }

        if (batch.Count > 0)
            total += InsertBatchOnConnection(conn, batch);

        return total;
    }

    private static int ImportJmDictStream(SqliteConnection conn, Stream stream, string source)
    {
        using var doc = JsonDocument.Parse(stream);
        if (!doc.RootElement.TryGetProperty("words", out var words) || words.ValueKind != JsonValueKind.Array)
            throw new InvalidDataException($"JSON 里没有 words 数组（来源 {source}）。");

        var batch = new List<WordEntry>(4096);
        int total = 0;

        foreach (var word in words.EnumerateArray())
        {
            var kanjiList = new List<string>();
            if (word.TryGetProperty("kanji", out var kanjiEl) && kanjiEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var k in kanjiEl.EnumerateArray())
                {
                    if (k.TryGetProperty("text", out var t) && t.GetString() is { Length: > 0 } s)
                        kanjiList.Add(s);
                }
            }

            var kanaList = new List<string>();
            if (word.TryGetProperty("kana", out var kanaEl) && kanaEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var k in kanaEl.EnumerateArray())
                {
                    if (k.TryGetProperty("text", out var t) && t.GetString() is { Length: > 0 } s)
                        kanaList.Add(KanaUtil.KatakanaToHiragana(s));
                }
            }

            var meanings = new List<string>();
            var posSet = new HashSet<string>();
            if (word.TryGetProperty("sense", out var senseEl) && senseEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var sense in senseEl.EnumerateArray())
                {
                    if (sense.TryGetProperty("partOfSpeech", out var posEl) && posEl.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var p in posEl.EnumerateArray())
                        {
                            if (p.GetString() is { Length: > 0 } ps)
                                posSet.Add(ps);
                        }
                    }

                    if (sense.TryGetProperty("gloss", out var glossEl) && glossEl.ValueKind == JsonValueKind.Array)
                    {
                        var glosses = new List<string>();
                        foreach (var g in glossEl.EnumerateArray())
                        {
                            if (g.TryGetProperty("text", out var gt) && gt.GetString() is { Length: > 0 } gs)
                                glosses.Add(gs);
                        }
                        if (glosses.Count > 0)
                            meanings.Add(string.Join("; ", glosses));
                    }
                }
            }

            if (meanings.Count == 0)
                continue;

            string primaryReading = kanaList.Count > 0 ? kanaList[0] : string.Empty;
            string posStr = string.Join(", ", posSet);

            var expressions = kanjiList.Count > 0 ? kanjiList : kanaList;
            foreach (var expr in expressions.Distinct())
            {
                batch.Add(new WordEntry(expr, primaryReading, posStr, meanings, source));
                if (batch.Count >= 4096)
                {
                    total += InsertBatchOnConnection(conn, batch);
                    batch.Clear();
                }
            }
        }

        if (batch.Count > 0)
            total += InsertBatchOnConnection(conn, batch);

        return total;
    }

    private static int InsertBatchOnConnection(SqliteConnection conn, IEnumerable<WordEntry> entries)
    {
        int count = 0;
        using var tx = conn.BeginTransaction();
        using var cmd = conn.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = """
            INSERT INTO entries (expression, reading, pos, meanings_json, source)
            VALUES ($expr, $reading, $pos, $meanings, $source);
            """;

        var pExpr = cmd.Parameters.Add("$expr", SqliteType.Text);
        var pReading = cmd.Parameters.Add("$reading", SqliteType.Text);
        var pPos = cmd.Parameters.Add("$pos", SqliteType.Text);
        var pMeanings = cmd.Parameters.Add("$meanings", SqliteType.Text);
        var pSource = cmd.Parameters.Add("$source", SqliteType.Text);

        foreach (var e in entries)
        {
            pExpr.Value = e.Expression;
            pReading.Value = e.Reading;
            pPos.Value = e.PartOfSpeech;
            pMeanings.Value = JsonSerializer.Serialize(e.Meanings);
            pSource.Value = e.Source;
            cmd.ExecuteNonQuery();
            count++;
        }

        tx.Commit();
        return count;
    }

    private static void WriteMeta(SqliteConnection conn, string key, string value)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = """
            INSERT INTO meta (key, value) VALUES ($key, $value)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value;
            """;
        cmd.Parameters.AddWithValue("$key", key);
        cmd.Parameters.AddWithValue("$value", value);
        cmd.ExecuteNonQuery();
    }

    private static string SanitizeId(string raw)
    {
        var sb = new StringBuilder(raw.Length);
        bool modified = false;
        foreach (char ch in raw.Trim())
        {
            if (char.IsAsciiLetterOrDigit(ch) || ch is '.' or '_' or '-')
            {
                sb.Append(ch);
            }
            else if (char.IsWhiteSpace(ch))
            {
                sb.Append('-');
                modified = true;
            }
            else
            {
                modified = true;
            }
        }

        string clean = sb.ToString().Trim('.', '-', '_');
        if (modified || string.IsNullOrEmpty(clean))
        {
            byte[] hash = SHA256.HashData(Encoding.UTF8.GetBytes(raw));
            string suffix = Convert.ToHexString(hash, 0, 3).ToLowerInvariant();
            clean = string.IsNullOrEmpty(clean) ? $"dict-{suffix}" : $"{clean}-{suffix}";
        }

        if (clean.Length > 80)
            clean = clean[..80];

        return clean;
    }

    private static List<string> ExtractYomitanMeanings(JsonElement el)
    {
        var list = new List<string>();
        if (el.ValueKind != JsonValueKind.Array)
            return list;

        foreach (var item in el.EnumerateArray())
        {
            if (item.ValueKind == JsonValueKind.String)
            {
                string? s = item.GetString()?.Trim();
                if (!string.IsNullOrEmpty(s))
                    list.Add(s);
            }
            else if (item.ValueKind == JsonValueKind.Object)
            {
                // Wiktionary conversions nest the actual glosses under a node marked
                // data.content = "glosses", surrounded by etymology, examples and links.
                // Plain dictionaries have no such marker, so fall back to the whole text.
                var glosses = new List<string>();
                CollectMarkedContent(item, "glosses", glosses);
                if (glosses.Count == 0)
                {
                    string text = FlattenStructuredContent(item).Trim();
                    if (!string.IsNullOrEmpty(text))
                        list.Add(text);
                }
                else
                {
                    list.AddRange(glosses.Where(g => !string.IsNullOrWhiteSpace(g)).Select(g => g.Trim()));
                }
            }
        }

        return list;
    }

    private static void CollectMarkedContent(JsonElement el, string marker, List<string> sink)
    {
        if (el.ValueKind != JsonValueKind.Object)
            return;

        bool marked = el.TryGetProperty("data", out var data)
            && data.ValueKind == JsonValueKind.Object
            && data.TryGetProperty("content", out var markerEl)
            && markerEl.GetString() == marker;

        if (marked && el.TryGetProperty("content", out var content))
        {
            sink.Add(FlattenStructuredContent(content));
            return;
        }

        if (el.TryGetProperty("content", out var child))
        {
            if (child.ValueKind == JsonValueKind.Array)
            {
                foreach (var c in child.EnumerateArray())
                    CollectMarkedContent(c, marker, sink);
            }
            else if (child.ValueKind == JsonValueKind.Object)
            {
                CollectMarkedContent(child, marker, sink);
            }
        }
    }

    private static string FlattenStructuredContent(JsonElement el)
    {
        switch (el.ValueKind)
        {
            case JsonValueKind.String:
                return el.GetString() ?? string.Empty;
            case JsonValueKind.Array:
                return string.Join("", el.EnumerateArray().Select(FlattenStructuredContent));
            case JsonValueKind.Object:
                if (el.TryGetProperty("content", out var content))
                    return FlattenStructuredContent(content);
                if (el.TryGetProperty("text", out var text))
                    return text.GetString() ?? string.Empty;
                return string.Empty;
            default:
                return string.Empty;
        }
    }

    public void Dispose() => _conn.Dispose();
}
