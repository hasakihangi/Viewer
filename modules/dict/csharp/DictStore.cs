using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Data.Sqlite;

namespace Dict;

public sealed class DictStore : IDisposable
{
    private readonly SqliteConnection _conn;

    public string DbPath { get; }

    public DictStore(string dbPath)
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
                source TEXT NOT NULL,
                extra_json TEXT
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

    public IReadOnlyList<WordEntry> Lookup(string word, string? readingHiragana = null, string? source = null, int limit = 8)
    {
        if (string.IsNullOrWhiteSpace(word))
            return Array.Empty<WordEntry>();

        string normalizedReading = KanaUtil.KatakanaToHiragana(readingHiragana);
        var results = new List<WordEntry>();

        using var cmd = _conn.CreateCommand();
        string sourceFilter = string.IsNullOrWhiteSpace(source) ? "" : " AND source = $source";
        cmd.CommandText = $"""
            SELECT expression, reading, pos, meanings_json, source, extra_json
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
            string? extraJson = reader.IsDBNull(5) ? null : reader.GetString(5);

            var meanings = JsonSerializer.Deserialize<List<string>>(meaningsJson) ?? new List<string>();
            results.Add(new WordEntry(expr, reading, pos, meanings, entrySource, extraJson));
        }

        return results;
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
            string format;
            List<string> capabilities;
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
                            source TEXT NOT NULL,
                            extra_json TEXT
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
                        format = "yomitan";
                        (count, capabilities) = ImportYomitanArchive(conn, archive, title);
                    }
                    else
                    {
                        var jsonEntry = archive.Entries.FirstOrDefault(e =>
                            e.Name.EndsWith(".json", StringComparison.OrdinalIgnoreCase));
                        if (jsonEntry is null)
                            throw new InvalidDataException($"压缩包里没有受支持的词典文件: {Path.GetFileName(fullSource)}");
                        title = Path.GetFileNameWithoutExtension(jsonEntry.Name);
                        using var stream = jsonEntry.Open();
                        (count, format, capabilities) = ImportJsonStream(conn, stream, title);
                    }
                }
                else if (ext.Equals(".json", StringComparison.OrdinalIgnoreCase))
                {
                    title = Path.GetFileNameWithoutExtension(fullSource);
                    using var stream = File.OpenRead(fullSource);
                    (count, format, capabilities) = ImportJsonStream(conn, stream, title);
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
                WriteMeta(conn, "format", format);
                WriteMeta(conn, "capabilities", JsonSerializer.Serialize(capabilities));
                WriteMeta(conn, "source_file", Path.GetFileName(fullSource));
                WriteMeta(conn, "built_at", DateTimeOffset.UtcNow.ToString("O"));
            }

            File.Move(tmpPath, destPath, overwrite: true);
            return new DictionaryBuildResult(id, title, count, format, capabilities);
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
        string format = "legacy";
        List<string> capabilities = ["pos", "examples", "refs"];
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

            string? existingTitle = ReadMeta(conn, "title");
            if (!string.IsNullOrWhiteSpace(existingTitle))
            {
                title = existingTitle.Trim();
            }
            else
            {
                title = Path.GetFileNameWithoutExtension(sourcePath);
                WriteMeta(conn, "title", title);
            }

            string? existingFormat = ReadMeta(conn, "format");
            if (!string.IsNullOrWhiteSpace(existingFormat))
                format = existingFormat.Trim();

            string? existingCaps = ReadMeta(conn, "capabilities");
            if (!string.IsNullOrWhiteSpace(existingCaps))
            {
                try
                {
                    var parsed = JsonSerializer.Deserialize<List<string>>(existingCaps);
                    if (parsed is { Count: > 0 })
                        capabilities = parsed;
                }
                catch { }
            }
        }

        File.Move(tmpPath, destPath, overwrite: true);
        return new DictionaryBuildResult(id, title, count, format, capabilities);
    }

    private static string? ReadMeta(SqliteConnection conn, string key)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT value FROM meta WHERE key = $key LIMIT 1;";
        cmd.Parameters.AddWithValue("$key", key);
        return cmd.ExecuteScalar() as string;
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
        catch { }
        return null;
    }

    private sealed class YomitanCapsTracker
    {
        public bool HasPos;
        public bool HasRuby;
        public bool HasExamples;
        public bool HasEtymology;
        public bool HasRefs;
        public bool HasBadges;
        public bool HasNotes;
        public bool HasForms;

        public List<string> ToList()
        {
            var caps = new List<string>();
            if (HasPos) caps.Add("pos");
            if (HasRuby) caps.Add("ruby");
            if (HasExamples) caps.Add("examples");
            if (HasNotes) caps.Add("notes");
            if (HasForms) caps.Add("forms");
            if (HasEtymology) caps.Add("etymology");
            if (HasRefs) caps.Add("refs");
            if (HasBadges) caps.Add("badges");
            return caps;
        }
    }

    private static (int Count, List<string> Capabilities) ImportYomitanArchive(SqliteConnection conn, ZipArchive archive, string source)
    {
        var batch = new List<WordEntry>(4096);
        int total = 0;
        var caps = new YomitanCapsTracker();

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
                if (!string.IsNullOrWhiteSpace(pos))
                {
                    caps.HasPos = true;
                    if (string.Equals(pos.Trim(), "forms", StringComparison.OrdinalIgnoreCase))
                        caps.HasForms = true;
                }

                var (meanings, extraJson) = ExtractYomitanDefinitions(item[5], caps);
                if (string.IsNullOrWhiteSpace(expr) || (meanings.Count == 0 && string.IsNullOrEmpty(extraJson)))
                    continue;

                if (string.IsNullOrWhiteSpace(reading))
                    reading = KanaUtil.KatakanaToHiragana(expr);

                batch.Add(new WordEntry(expr, reading, pos, meanings, source, extraJson));
                if (batch.Count >= 4096)
                {
                    total += InsertBatchOnConnection(conn, batch);
                    batch.Clear();
                }
            }
        }

        if (batch.Count > 0)
            total += InsertBatchOnConnection(conn, batch);

        return (total, caps.ToList());
    }

    private static (int Count, string Format, List<string> Capabilities) ImportJsonStream(SqliteConnection conn, Stream stream, string source)
    {
        using var doc = JsonDocument.Parse(stream);
        var root = doc.RootElement;

        if (root.ValueKind == JsonValueKind.Object
            && root.TryGetProperty("words", out var words)
            && words.ValueKind == JsonValueKind.Array)
        {
            var (count, caps) = ImportJmDictSimplifiedWords(conn, words, source);
            return (count, "jmdict-simplified", caps);
        }

        if (root.ValueKind == JsonValueKind.Array)
        {
            var (count, caps) = ImportJmDictCnArray(conn, root, source);
            return (count, "jmdict-cn", caps);
        }

        throw new InvalidDataException($"不支持的 JSON 词典结构（来源 {source}）。");
    }

    private static (int Count, List<string> Capabilities) ImportJmDictSimplifiedWords(SqliteConnection conn, JsonElement words, string source)
    {
        var batch = new List<WordEntry>(4096);
        int total = 0;
        bool hasPos = false;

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
            if (!string.IsNullOrEmpty(posStr))
                hasPos = true;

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

        var caps = new List<string>();
        if (hasPos) caps.Add("pos");
        return (total, caps);
    }

    private static (int Count, List<string> Capabilities) ImportJmDictCnArray(SqliteConnection conn, JsonElement arr, string source)
    {
        var batch = new List<WordEntry>(4096);
        int total = 0;

        bool hasPos = false;
        bool hasZh = false;
        bool hasEn = false;
        bool hasExamples = false;
        bool hasExampleZh = false;
        bool hasJlpt = false;

        foreach (var word in arr.EnumerateArray())
        {
            if (word.ValueKind != JsonValueKind.Object)
                continue;

            var kanjiList = new List<string>();
            if (word.TryGetProperty("kanji", out var kanjiEl) && kanjiEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var k in kanjiEl.EnumerateArray())
                {
                    if (k.ValueKind == JsonValueKind.Object
                        && k.TryGetProperty("text", out var t)
                        && t.ValueKind == JsonValueKind.String
                        && t.GetString() is { Length: > 0 } s)
                        kanjiList.Add(s);
                }
            }

            var kanaList = new List<string>();
            if (word.TryGetProperty("kana", out var kanaEl) && kanaEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var k in kanaEl.EnumerateArray())
                {
                    if (k.ValueKind == JsonValueKind.Object
                        && k.TryGetProperty("text", out var t)
                        && t.ValueKind == JsonValueKind.String
                        && t.GetString() is { Length: > 0 } s)
                        kanaList.Add(KanaUtil.KatakanaToHiragana(s));
                }
            }

            if (kanjiList.Count == 0 && kanaList.Count == 0)
                continue;

            string jlpt = "";
            if (word.TryGetProperty("jlpt", out var jlptEl) && jlptEl.ValueKind == JsonValueKind.String)
            {
                jlpt = jlptEl.GetString()?.Trim() ?? "";
                if (!string.IsNullOrEmpty(jlpt) && !string.Equals(jlpt, "untagged", StringComparison.OrdinalIgnoreCase))
                    hasJlpt = true;
            }

            var zhArr = new JsonArray();
            var zhFallbackMeanings = new List<string>();
            if (word.TryGetProperty("senses_zh", out var zhEl) && zhEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var sense in zhEl.EnumerateArray())
                {
                    if (sense.ValueKind != JsonValueKind.Object)
                        continue;
                    var glosses = new JsonArray();
                    var glossStrings = new List<string>();
                    if (sense.TryGetProperty("glosses", out var gEl) && gEl.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var g in gEl.EnumerateArray())
                        {
                            if (g.ValueKind == JsonValueKind.String && g.GetString() is { Length: > 0 } gs)
                            {
                                string trimmed = gs.Trim();
                                if (trimmed.Length > 0)
                                {
                                    glosses.Add(trimmed);
                                    glossStrings.Add(trimmed);
                                }
                            }
                        }
                    }

                    string context = "";
                    if (sense.TryGetProperty("context", out var ctxEl) && ctxEl.ValueKind == JsonValueKind.String)
                        context = ctxEl.GetString()?.Trim() ?? "";

                    if (glosses.Count > 0)
                    {
                        hasZh = true;
                        var obj = new JsonObject { ["glosses"] = glosses };
                        if (!string.IsNullOrEmpty(context))
                            obj["context"] = context;
                        zhArr.Add(obj);
                        zhFallbackMeanings.Add(string.Join("；", glossStrings));
                    }
                }
            }

            var posSet = new HashSet<string>();
            var enArr = new JsonArray();
            var enFallbackMeanings = new List<string>();
            if (word.TryGetProperty("senses_en", out var enEl) && enEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var sense in enEl.EnumerateArray())
                {
                    if (sense.ValueKind != JsonValueKind.Object)
                        continue;
                    var sensePos = new JsonArray();
                    if (sense.TryGetProperty("pos", out var posEl) && posEl.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var p in posEl.EnumerateArray())
                        {
                            if (p.ValueKind == JsonValueKind.String && p.GetString() is { Length: > 0 } ps)
                            {
                                string trimmed = ps.Trim();
                                if (trimmed.Length > 0)
                                {
                                    posSet.Add(trimmed);
                                    sensePos.Add(trimmed);
                                }
                            }
                        }
                    }

                    var glosses = new JsonArray();
                    var glossStrings = new List<string>();
                    if (sense.TryGetProperty("glosses", out var gEl) && gEl.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var g in gEl.EnumerateArray())
                        {
                            if (g.ValueKind == JsonValueKind.String && g.GetString() is { Length: > 0 } gs)
                            {
                                string trimmed = gs.Trim();
                                if (trimmed.Length > 0)
                                {
                                    glosses.Add(trimmed);
                                    glossStrings.Add(trimmed);
                                }
                            }
                        }
                    }

                    if (glosses.Count > 0)
                    {
                        hasEn = true;
                        var obj = new JsonObject { ["glosses"] = glosses };
                        if (sensePos.Count > 0)
                            obj["pos"] = sensePos;
                        enArr.Add(obj);
                        enFallbackMeanings.Add(string.Join("; ", glossStrings));
                    }
                }
            }

            var examplesArr = new JsonArray();
            if (word.TryGetProperty("examples", out var exEl) && exEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var ex in exEl.EnumerateArray())
                {
                    if (ex.ValueKind != JsonValueKind.Object)
                        continue;
                    string jp = ex.TryGetProperty("jp", out var jpEl) && jpEl.ValueKind == JsonValueKind.String
                        ? (jpEl.GetString()?.Trim() ?? "")
                        : "";
                    string zh = ex.TryGetProperty("zh", out var exZhEl) && exZhEl.ValueKind == JsonValueKind.String
                        ? (exZhEl.GetString()?.Trim() ?? "")
                        : "";
                    string level = ex.TryGetProperty("level", out var lvlEl) && lvlEl.ValueKind == JsonValueKind.String
                        ? (lvlEl.GetString()?.Trim() ?? "")
                        : "";
                    if (string.IsNullOrEmpty(jp))
                        continue;
                    hasExamples = true;
                    if (!string.IsNullOrEmpty(zh))
                        hasExampleZh = true;
                    var exObj = new JsonObject { ["jp"] = jp };
                    if (!string.IsNullOrEmpty(zh))
                        exObj["zh"] = zh;
                    if (!string.IsNullOrEmpty(level))
                        exObj["level"] = level;
                    examplesArr.Add(exObj);
                }
            }

            var meanings = zhFallbackMeanings.Count > 0 ? zhFallbackMeanings : enFallbackMeanings;
            if (meanings.Count == 0)
                continue;

            string primaryReading = kanaList.Count > 0 ? kanaList[0] : string.Empty;
            string posStr = string.Join(", ", posSet);
            if (!string.IsNullOrEmpty(posStr))
                hasPos = true;

            var extraObj = new JsonObject { ["kind"] = "jmdict-cn" };
            if (!string.IsNullOrEmpty(jlpt))
                extraObj["jlpt"] = jlpt;
            if (zhArr.Count > 0)
                extraObj["zh"] = zhArr;
            if (enArr.Count > 0)
                extraObj["en"] = enArr;
            if (examplesArr.Count > 0)
                extraObj["examples"] = examplesArr;
            string extraJson = extraObj.ToJsonString();

            var expressions = kanjiList.Count > 0 ? kanjiList : kanaList;
            foreach (var expr in expressions.Distinct())
            {
                batch.Add(new WordEntry(expr, primaryReading, posStr, meanings, source, extraJson));
                if (batch.Count >= 4096)
                {
                    total += InsertBatchOnConnection(conn, batch);
                    batch.Clear();
                }
            }
        }

        if (batch.Count > 0)
            total += InsertBatchOnConnection(conn, batch);

        var caps = new List<string>();
        if (hasPos) caps.Add("pos");
        if (hasZh) caps.Add("zh");
        if (hasEn) caps.Add("en");
        if (hasExamples) caps.Add("examples");
        if (hasExampleZh) caps.Add("exampleZh");
        if (hasJlpt) caps.Add("jlpt");
        return (total, caps);
    }

    private static int InsertBatchOnConnection(SqliteConnection conn, IEnumerable<WordEntry> entries)
    {
        int count = 0;
        using var tx = conn.BeginTransaction();
        using var cmd = conn.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = """
            INSERT INTO entries (expression, reading, pos, meanings_json, source, extra_json)
            VALUES ($expr, $reading, $pos, $meanings, $source, $extra);
            """;

        var pExpr = cmd.Parameters.Add("$expr", SqliteType.Text);
        var pReading = cmd.Parameters.Add("$reading", SqliteType.Text);
        var pPos = cmd.Parameters.Add("$pos", SqliteType.Text);
        var pMeanings = cmd.Parameters.Add("$meanings", SqliteType.Text);
        var pSource = cmd.Parameters.Add("$source", SqliteType.Text);
        var pExtra = cmd.Parameters.Add("$extra", SqliteType.Text);

        foreach (var e in entries)
        {
            pExpr.Value = e.Expression;
            pReading.Value = e.Reading;
            pPos.Value = e.PartOfSpeech;
            pMeanings.Value = JsonSerializer.Serialize(e.Meanings);
            pSource.Value = e.Source;
            pExtra.Value = (object?)e.ExtraJson ?? DBNull.Value;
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

    private static (List<string> Meanings, string? ExtraJson) ExtractYomitanDefinitions(JsonElement el, YomitanCapsTracker caps)
    {
        var meanings = new List<string>();
        if (el.ValueKind != JsonValueKind.Array)
            return (meanings, null);

        JsonArray? structuredItems = null;

        foreach (var item in el.EnumerateArray())
        {
            if (item.ValueKind == JsonValueKind.String)
            {
                string? s = item.GetString()?.Trim();
                if (!string.IsNullOrEmpty(s))
                {
                    meanings.Add(s);
                    ScanPlainTextCaps(s, caps);
                }
            }
            else if (item.ValueKind == JsonValueKind.Object)
            {
                var sanitized = SanitizeYomitanNode(item, caps);
                if (sanitized is not null)
                {
                    structuredItems ??= new JsonArray();
                    structuredItems.Add(sanitized);
                }

                var glosses = new List<string>();
                CollectMarkedContent(item, "glosses", glosses);
                if (glosses.Count == 0)
                {
                    string text = FlattenStructuredContent(item).Trim();
                    if (!string.IsNullOrEmpty(text))
                    {
                        meanings.Add(text);
                        ScanPlainTextCaps(text, caps);
                    }
                }
                else
                {
                    foreach (var g in glosses)
                    {
                        string trimmed = g.Trim();
                        if (!string.IsNullOrEmpty(trimmed))
                        {
                            meanings.Add(trimmed);
                            ScanPlainTextCaps(trimmed, caps);
                        }
                    }
                }
            }
        }

        string? extraJson = null;
        if (structuredItems is { Count: > 0 })
        {
            var wrapper = new JsonObject
            {
                ["kind"] = "yomitan",
                ["items"] = structuredItems
            };
            extraJson = wrapper.ToJsonString();
        }

        return (meanings, extraJson);
    }

    private static void ScanPlainTextCaps(string text, YomitanCapsTracker caps)
    {
        if (!caps.HasExamples && (text.Contains('▲') || text.Contains("例 ") || text.Contains("例　")))
            caps.HasExamples = true;
        if (!caps.HasRefs && (text.Contains('⇔') || text.Contains('⇒') || text.Contains('→')))
            caps.HasRefs = true;
    }

    private static JsonNode? SanitizeYomitanNode(JsonElement el, YomitanCapsTracker caps)
    {
        switch (el.ValueKind)
        {
            case JsonValueKind.String:
                {
                    string s = el.GetString() ?? "";
                    ScanPlainTextCaps(s, caps);
                    return JsonValue.Create(s);
                }
            case JsonValueKind.Array:
                {
                    var arr = new JsonArray();
                    foreach (var item in el.EnumerateArray())
                    {
                        var child = SanitizeYomitanNode(item, caps);
                        if (child is not null)
                            arr.Add(child);
                    }
                    return arr.Count > 0 ? arr : null;
                }
            case JsonValueKind.Object:
                {
                    // Unwrap top-level { type: "structured-content", content: ... }
                    if (el.TryGetProperty("type", out var typeEl)
                        && typeEl.ValueKind == JsonValueKind.String
                        && string.Equals(typeEl.GetString(), "structured-content", StringComparison.OrdinalIgnoreCase)
                        && el.TryGetProperty("content", out var scContent))
                    {
                        return SanitizeYomitanNode(scContent, caps);
                    }

                    // Skip images/links-only empty nodes
                    string? tag = el.TryGetProperty("tag", out var tagEl) && tagEl.ValueKind == JsonValueKind.String
                        ? tagEl.GetString()
                        : null;
                    if (string.Equals(tag, "img", StringComparison.OrdinalIgnoreCase))
                        return null;

                    var obj = new JsonObject();
                    if (!string.IsNullOrEmpty(tag))
                    {
                        obj["tag"] = tag;
                        if (tag.Equals("ruby", StringComparison.OrdinalIgnoreCase) || tag.Equals("rt", StringComparison.OrdinalIgnoreCase))
                            caps.HasRuby = true;
                        else if (tag.Equals("sup", StringComparison.OrdinalIgnoreCase) || tag.Equals("sub", StringComparison.OrdinalIgnoreCase))
                            caps.HasBadges = true;
                    }

                    string? dataContent = null;
                    if (el.TryGetProperty("data", out var dataEl) && dataEl.ValueKind == JsonValueKind.Object)
                    {
                        if (dataEl.TryGetProperty("content", out var dcEl) && dcEl.ValueKind == JsonValueKind.String)
                        {
                            dataContent = dcEl.GetString();
                            if (!string.IsNullOrEmpty(dataContent))
                            {
                                obj["role"] = dataContent;
                                string lower = dataContent.ToLowerInvariant();
                                if (lower.Contains("example"))
                                    caps.HasExamples = true;
                                if (lower.Contains("note"))
                                    caps.HasNotes = true;
                                if (lower.Contains("form"))
                                    caps.HasForms = true;
                                if (lower.Contains("reference"))
                                    caps.HasRefs = true;
                                if (lower.Contains("etymology") || lower.Contains("preamble"))
                                    caps.HasEtymology = true;
                                if (lower.Contains("accent") || lower.Contains("pitch") || lower.Contains("badge") || lower.Contains("grade"))
                                    caps.HasBadges = true;
                            }
                        }
                    }

                    if (el.TryGetProperty("lang", out var langEl) && langEl.ValueKind == JsonValueKind.String)
                    {
                        string? lang = langEl.GetString()?.Trim();
                        if (!string.IsNullOrEmpty(lang))
                            obj["lang"] = lang;
                    }

                    if (el.TryGetProperty("style", out var styleEl) && styleEl.ValueKind == JsonValueKind.Object)
                    {
                        string? va = styleEl.TryGetProperty("verticalAlign", out var vaEl) && vaEl.ValueKind == JsonValueKind.String
                            ? vaEl.GetString()
                            : null;
                        string? fw = styleEl.TryGetProperty("fontWeight", out var fwEl) && fwEl.ValueKind == JsonValueKind.String
                            ? fwEl.GetString()
                            : null;
                        string? fs = styleEl.TryGetProperty("fontStyle", out var fsEl) && fsEl.ValueKind == JsonValueKind.String
                            ? fsEl.GetString()
                            : null;
                        string? ta = styleEl.TryGetProperty("textAlign", out var taEl) && taEl.ValueKind == JsonValueKind.String
                            ? taEl.GetString()
                            : null;

                        if (string.Equals(va, "super", StringComparison.OrdinalIgnoreCase)
                            || string.Equals(va, "sub", StringComparison.OrdinalIgnoreCase))
                        {
                            obj["va"] = va;
                            caps.HasBadges = true;
                        }
                        if (string.Equals(fw, "bold", StringComparison.OrdinalIgnoreCase))
                            obj["b"] = true;
                        if (string.Equals(fs, "italic", StringComparison.OrdinalIgnoreCase))
                            obj["i"] = true;
                        if (ta is "left" or "center" or "right")
                            obj["ta"] = ta;
                    }

                    if (el.TryGetProperty("content", out var contentEl))
                    {
                        var child = SanitizeYomitanNode(contentEl, caps);
                        if (child is not null)
                            obj["content"] = child;
                    }
                    else if (el.TryGetProperty("text", out var textEl) && textEl.ValueKind == JsonValueKind.String)
                    {
                        string s = textEl.GetString() ?? "";
                        ScanPlainTextCaps(s, caps);
                        obj["content"] = s;
                    }

                    if (obj.Count == 0)
                        return null;
                    bool keepEmpty = string.Equals(tag, "br", StringComparison.OrdinalIgnoreCase)
                        || string.Equals(tag, "th", StringComparison.OrdinalIgnoreCase)
                        || string.Equals(tag, "td", StringComparison.OrdinalIgnoreCase);
                    if (obj.Count == 1 && obj.ContainsKey("tag") && !keepEmpty)
                        return null;
                    return obj;
                }
            default:
                return null;
        }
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

    private static readonly HashSet<string> BlockTags = new(StringComparer.OrdinalIgnoreCase)
    {
        "div", "p", "li", "ul", "ol", "tr", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6", "details", "summary"
    };

    private static string FlattenStructuredContent(JsonElement el)
    {
        var sb = new StringBuilder();
        AppendStructuredContent(el, sb);
        var lines = sb.ToString()
            .Replace("\r\n", "\n")
            .Replace('\r', '\n')
            .Split('\n')
            .Select(l => l.Trim())
            .Where(l => l.Length > 0);
        return string.Join("\n", lines);
    }

    private static void AppendStructuredContent(JsonElement el, StringBuilder sb)
    {
        switch (el.ValueKind)
        {
            case JsonValueKind.String:
                sb.Append(el.GetString());
                break;
            case JsonValueKind.Array:
                foreach (var item in el.EnumerateArray())
                    AppendStructuredContent(item, sb);
                break;
            case JsonValueKind.Object:
                string? tag = null;
                if (el.TryGetProperty("tag", out var tagEl) && tagEl.ValueKind == JsonValueKind.String)
                    tag = tagEl.GetString();

                if (string.Equals(tag, "rt", StringComparison.OrdinalIgnoreCase)
                    || string.Equals(tag, "rp", StringComparison.OrdinalIgnoreCase))
                {
                    break;
                }

                if (string.Equals(tag, "br", StringComparison.OrdinalIgnoreCase))
                {
                    sb.Append('\n');
                    break;
                }

                bool isBlock = tag != null && BlockTags.Contains(tag);
                if (isBlock && sb.Length > 0 && sb[^1] != '\n')
                    sb.Append('\n');

                if (el.TryGetProperty("content", out var content))
                    AppendStructuredContent(content, sb);
                else if (el.TryGetProperty("text", out var text))
                    sb.Append(text.GetString());

                if (isBlock && sb.Length > 0 && sb[^1] != '\n')
                    sb.Append('\n');
                break;
        }
    }

    public void Dispose() => _conn.Dispose();
}
