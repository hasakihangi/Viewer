using System.Globalization;
using System.IO;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Viewer.Host;

internal static partial class NotepadStore
{
    private const string CreateTimeFormat = "yyyy-MM-dd HH:mm:ss";
    private const int MaxFrontmatterScanLines = 64;

    private static readonly Regex HeadingLineRegex = new(@"^(>{1,6})\s(.*)$", RegexOptions.Compiled);
    private static readonly Regex CloseLineRegex = new(@"^(<{1,6})\s*$", RegexOptions.Compiled);
    private static readonly Regex ImageLineRegex = new(@"^@img\s+(.+)$", RegexOptions.Compiled);
    private static readonly Regex NeedsEscapeRegex = new(@"^\\*(>{1,6}\s|<{1,6}\s*$|@img\s)", RegexOptions.Compiled);
    private static readonly Regex EscapedLineRegex = new(@"^\\(\\*)(>{1,6}\s|<{1,6}\s*$|@img\s)", RegexOptions.Compiled);

    private static (long? CreatedAt, List<string> Tags) TryReadFrontmatterMeta(string physicalFilePath)
    {
        long? createdAt = null;
        List<string> tags = [];
        try
        {
            using var fs = new FileStream(physicalFilePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, bufferSize: 512);
            using var reader = new StreamReader(fs, Utf8NoBom, detectEncodingFromByteOrderMarks: true, bufferSize: 512);
            var firstLine = reader.ReadLine();
            if (firstLine == null || firstLine.TrimEnd() != "---")
                return (null, tags);

            for (var i = 0; i < MaxFrontmatterScanLines; i++)
            {
                var line = reader.ReadLine();
                if (line == null || line.TrimEnd() == "---")
                    break;

                var colon = line.IndexOf(':');
                if (colon <= 0)
                    continue;
                var key = line[..colon].Trim();
                var val = line[(colon + 1)..].Trim();

                if (createdAt == null && string.Equals(key, "create-time", StringComparison.OrdinalIgnoreCase))
                {
                    if (TryParseCreateTime(val, out var dt))
                        createdAt = new DateTimeOffset(dt).ToUnixTimeMilliseconds();
                }
                else if (tags.Count == 0 && string.Equals(key, "tags", StringComparison.OrdinalIgnoreCase))
                {
                    tags = ParseTagsFrontmatterValue(val);
                }
            }
        }
        catch
        {
            // Ignore unreadable files.
        }
        return (createdAt, tags);
    }

    private static List<string> ParseTagsFrontmatterValue(string rawValue)
    {
        var trimmed = (rawValue ?? "").Trim();
        if (string.IsNullOrEmpty(trimmed))
            return [];

        if (trimmed.StartsWith('[') && trimmed.EndsWith(']'))
        {
            try
            {
                var parsed = JsonSerializer.Deserialize<List<string>>(trimmed, Options);
                if (parsed != null)
                {
                    return parsed
                        .Select(s => (s ?? "").Trim())
                        .Where(s => !string.IsNullOrEmpty(s))
                        .Distinct(StringComparer.OrdinalIgnoreCase)
                        .ToList();
                }
            }
            catch
            {
                // Fallback to simple comma split below.
            }

            var inner = trimmed[1..^1].Trim();
            if (string.IsNullOrEmpty(inner))
                return [];
            return inner.Split(',')
                .Select(s => s.Trim().Trim('"', '\''))
                .Where(s => !string.IsNullOrEmpty(s))
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
        }

        return [];
    }

    private static string FormatTagsFrontmatterLine(List<string> tags)
    {
        var encoded = JsonSerializer.Serialize(tags, new JsonSerializerOptions
        {
            Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping
        });
        return $"tags: {encoded}";
    }

    private static long? TryReadCreateTimeMs(string physicalFilePath) =>
        TryReadFrontmatterMeta(physicalFilePath).CreatedAt;

    private static bool TryParseCreateTime(string value, out DateTime result)
    {
        result = default;
        if (string.IsNullOrWhiteSpace(value))
            return false;
        if (DateTime.TryParseExact(value, CreateTimeFormat, CultureInfo.InvariantCulture, DateTimeStyles.AssumeLocal, out result))
            return true;
        return DateTime.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.AssumeLocal, out result);
    }

    private static bool TryExtractFrontmatter(string raw, out List<string> frontmatterLines, out string body)
    {
        frontmatterLines = [];
        var normalized = (raw ?? "").Replace("\r\n", "\n").Replace('\r', '\n');
        body = normalized;
        if (string.IsNullOrEmpty(normalized))
            return false;

        var lines = normalized.Split('\n');
        if (lines.Length < 3 || lines[0].TrimEnd() != "---")
            return false;

        var closeIdx = -1;
        var limit = Math.Min(lines.Length, MaxFrontmatterScanLines + 2);
        for (var i = 1; i < limit; i++)
        {
            if (lines[i].TrimEnd() == "---")
            {
                closeIdx = i;
                break;
            }
        }

        if (closeIdx < 1)
            return false;

        for (var i = 1; i < closeIdx; i++)
            frontmatterLines.Add(lines[i]);

        body = closeIdx + 1 < lines.Length ? string.Join("\n", lines[(closeIdx + 1)..]) : "";
        return true;
    }

    private static List<string> BuildFrontmatterForSave(string physicalFilePath, out bool addedCreateTime)
    {
        addedCreateTime = false;
        List<string> lines = [];
        var hasCreateTime = false;

        if (File.Exists(physicalFilePath))
        {
            try
            {
                var existing = File.ReadAllText(physicalFilePath, Utf8NoBom);
                if (TryExtractFrontmatter(existing, out var existingLines, out _))
                {
                    lines = existingLines;
                    foreach (var line in lines)
                    {
                        var colon = line.IndexOf(':');
                        if (colon > 0 && string.Equals(line[..colon].Trim(), "create-time", StringComparison.OrdinalIgnoreCase))
                        {
                            if (!string.IsNullOrWhiteSpace(line[(colon + 1)..]))
                                hasCreateTime = true;
                            break;
                        }
                    }
                }
            }
            catch
            {
                // Fall through to generate fresh create-time.
            }
        }

        if (!hasCreateTime)
        {
            var dt = DateTime.Now;
            if (File.Exists(physicalFilePath))
            {
                try
                {
                    var created = File.GetCreationTime(physicalFilePath);
                    if (created.Year >= 2000 && created <= DateTime.Now.AddDays(1))
                        dt = created;
                }
                catch { }
            }

            var entry = $"create-time: {dt.ToString(CreateTimeFormat, CultureInfo.InvariantCulture)}";
            var replaced = false;
            for (var i = 0; i < lines.Count; i++)
            {
                var colon = lines[i].IndexOf(':');
                if (colon > 0 && string.Equals(lines[i][..colon].Trim(), "create-time", StringComparison.OrdinalIgnoreCase))
                {
                    lines[i] = entry;
                    replaced = true;
                    break;
                }
            }
            if (!replaced)
                lines.Add(entry);
            addedCreateTime = true;
        }

        return lines;
    }

    private static string PrependFrontmatter(List<string> frontmatterLines, string body)
    {
        var header = new List<string>(frontmatterLines.Count + 2) { "---" };
        header.AddRange(frontmatterLines);
        header.Add("---");
        var fm = string.Join("\n", header);
        return string.IsNullOrEmpty(body) ? fm + "\n" : fm + "\n" + body;
    }

    private static List<NoteBlock> Parse(string fullNote, string raw)
    {
        var blocks = new List<NoteBlock>();
        if (string.IsNullOrEmpty(raw))
            return blocks;

        TryExtractFrontmatter(raw, out _, out var normalized);
        if (string.IsNullOrEmpty(normalized))
            return blocks;

        var lines = normalized.Split('\n');
        var textLines = new List<string>();

        void FlushText()
        {
            if (textLines.Count == 0)
                return;
            blocks.Add(new NoteBlock
            {
                Type = "text",
                Text = string.Join("\n", textLines)
            });
            textLines.Clear();
        }

        foreach (var line in lines)
        {
            var headingMatch = HeadingLineRegex.Match(line);
            if (headingMatch.Success)
            {
                FlushText();
                blocks.Add(new NoteBlock
                {
                    Type = "heading",
                    Level = headingMatch.Groups[1].Value.Length,
                    Text = headingMatch.Groups[2].Value
                });
                continue;
            }

            var closeMatch = CloseLineRegex.Match(line);
            if (closeMatch.Success)
            {
                FlushText();
                blocks.Add(new NoteBlock
                {
                    Type = "close",
                    Level = closeMatch.Groups[1].Value.Length
                });
                continue;
            }

            var imgMatch = ImageLineRegex.Match(line);
            if (imgMatch.Success)
            {
                var rel = imgMatch.Groups[1].Value.Trim().Replace('\\', '/');
                if (TryResolveAssetPath(fullNote, rel, out var full))
                {
                    FlushText();
                    var (rects, crop) = ReadImageAnnotations(full);
                    blocks.Add(new NoteBlock
                    {
                        Type = "image",
                        File = NormalizeFileName(rel),
                        Path = full,
                        Rects = rects,
                        Crop = crop
                    });
                    continue;
                }
            }

            var unescaped = EscapedLineRegex.IsMatch(line) ? line[1..] : line;
            textLines.Add(unescaped);
        }

        FlushText();
        return blocks;
    }

    private static string Serialize(List<NoteBlock> blocks)
    {
        var lines = new List<string>();
        foreach (var block in blocks)
        {
            if (block == null)
                continue;

            if (block.Type == "heading")
            {
                var level = Math.Clamp(block.Level <= 0 ? 1 : block.Level, 1, 6);
                var singleLine = (block.Text ?? "").Replace("\r\n", " ").Replace('\n', ' ').Replace('\r', ' ');
                lines.Add(new string('>', level) + " " + singleLine);
            }
            else if (block.Type == "close")
            {
                var level = Math.Clamp(block.Level <= 0 ? 1 : block.Level, 1, 6);
                lines.Add(new string('<', level));
            }
            else if (block.Type == "image")
            {
                var file = NormalizeFileName(block.File ?? "");
                if (!string.IsNullOrEmpty(file))
                    lines.Add("@img " + file);
            }
            else
            {
                var text = (block.Text ?? "").Replace("\r\n", "\n").Replace('\r', '\n');
                foreach (var line in text.Split('\n'))
                {
                    lines.Add(NeedsEscapeRegex.IsMatch(line) ? "\\" + line : line);
                }
            }
        }

        return string.Join("\n", lines);
    }

    private sealed record TrashedAsset(byte[] Bytes, string? AnnotJson, long SavedAtTicks);

    private static readonly Dictionary<string, TrashedAsset> SessionAssetTrash = new(StringComparer.OrdinalIgnoreCase);
    private const int MaxTrashedAssetCount = 64;
    private const long MaxTrashedAssetTotalBytes = 128L * 1024 * 1024;

    private static void StashAssetInTrash(string fullPath)
    {
        try
        {
            if (fullPath.EndsWith(".data.json", StringComparison.OrdinalIgnoreCase))
                return;
            if (!File.Exists(fullPath))
                return;

            var bytes = File.ReadAllBytes(fullPath);
            if (bytes.Length == 0 || bytes.Length > 32 * 1024 * 1024)
                return;

            string? annotJson = null;
            var annotPath = GetAnnotationPath(fullPath);
            if (File.Exists(annotPath))
            {
                try { annotJson = File.ReadAllText(annotPath, Utf8NoBom); } catch { }
            }

            SessionAssetTrash[Path.GetFullPath(fullPath)] = new TrashedAsset(bytes, annotJson, DateTime.UtcNow.Ticks);
            TrimSessionAssetTrash();
        }
        catch
        {
            // Non-fatal.
        }
    }

    private static void TrimSessionAssetTrash()
    {
        long total = 0;
        foreach (var item in SessionAssetTrash.Values)
            total += item.Bytes.Length;

        while (SessionAssetTrash.Count > MaxTrashedAssetCount || total > MaxTrashedAssetTotalBytes)
        {
            string? oldestKey = null;
            long oldestTicks = long.MaxValue;
            foreach (var kv in SessionAssetTrash)
            {
                if (kv.Value.SavedAtTicks < oldestTicks)
                {
                    oldestTicks = kv.Value.SavedAtTicks;
                    oldestKey = kv.Key;
                }
            }
            if (oldestKey == null) break;
            total -= SessionAssetTrash[oldestKey].Bytes.Length;
            SessionAssetTrash.Remove(oldestKey);
        }
    }

    private static bool TryTakeAssetFromTrash(string fullPath, out byte[] bytes, out string? annotJson)
    {
        var key = Path.GetFullPath(fullPath);
        if (SessionAssetTrash.TryGetValue(key, out var item))
        {
            bytes = item.Bytes;
            annotJson = item.AnnotJson;
            return true;
        }
        bytes = [];
        annotJson = null;
        return false;
    }

    private static void RestoreMissingAssetsFromTrash(string fullNote, List<NoteBlock> blocks)
    {
        try
        {
            if (SessionAssetTrash.Count == 0)
                return;

            foreach (var block in blocks)
            {
                if (block.Type != "image")
                    continue;
                if (!TryResolveAssetPath(fullNote, block.File ?? "", out var full))
                    continue;
                if (File.Exists(full))
                    continue;
                if (!TryTakeAssetFromTrash(full, out var bytes, out var annotJson))
                    continue;

                var dir = Path.GetDirectoryName(full);
                if (!string.IsNullOrEmpty(dir))
                    Directory.CreateDirectory(dir);
                File.WriteAllBytes(full, bytes);
                if (!string.IsNullOrEmpty(annotJson))
                {
                    try { File.WriteAllText(GetAnnotationPath(full), annotJson, Utf8NoBom); } catch { }
                }
            }
        }
        catch
        {
            // Non-fatal.
        }
    }

    private static void CleanupUnusedAssets(string fullNote, List<NoteBlock> blocks)
    {
        try
        {
            var assetsDir = GetNoteAssetDir(fullNote);
            if (!Directory.Exists(assetsDir))
                return;

            var referenced = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var block in blocks)
            {
                if (block.Type == "image" && TryResolveAssetPath(fullNote, block.File ?? "", out var full))
                {
                    referenced.Add(full);
                    referenced.Add(GetAnnotationPath(full));
                }
            }

            var noteFileName = Path.GetFileName(fullNote);
            var noteTempName = noteFileName + ".tmp";
            var remaining = 0;
            foreach (var file in Directory.EnumerateFiles(assetsDir))
            {
                var name = Path.GetFileName(file);
                if (string.Equals(name, noteFileName, StringComparison.OrdinalIgnoreCase)
                    || string.Equals(name, noteTempName, StringComparison.OrdinalIgnoreCase))
                {
                    remaining++;
                    continue;
                }

                var full = Path.GetFullPath(file);
                if (!referenced.Contains(full))
                {
                    // Guard against races where an image was just written before the debounced save includes its block.
                    try
                    {
                        var age = DateTime.UtcNow - File.GetLastWriteTimeUtc(full);
                        if (age >= TimeSpan.Zero && age < TimeSpan.FromSeconds(30))
                        {
                            remaining++;
                            continue;
                        }
                    }
                    catch { }
                    StashAssetInTrash(full);
                    try { File.Delete(full); } catch { remaining++; }
                }
                else
                {
                    remaining++;
                }
            }

            if (remaining == 0 && !Directory.EnumerateFileSystemEntries(assetsDir).Any())
            {
                try { Directory.Delete(assetsDir, recursive: false); } catch { }
            }
        }
        catch
        {
            // Ignore cleanup errors.
        }
    }

    private static string GetAnnotationPath(string imageFullPath) => imageFullPath + ".data.json";

    private static AnnotationCrop? NormalizeCrop(AnnotationCrop? crop)
    {
        if (crop == null)
            return null;
        var x = Math.Clamp(crop.X, 0, 1);
        var y = Math.Clamp(crop.Y, 0, 1);
        var w = Math.Clamp(crop.W, 0, 1 - x);
        var h = Math.Clamp(crop.H, 0, 1 - y);
        if (w < 0.01 || h < 0.01)
            return null;
        if (x <= 0.0005 && y <= 0.0005 && w >= 0.9995 && h >= 0.9995)
            return null;
        return new AnnotationCrop { X = x, Y = y, W = w, H = h };
    }

    private static (List<AnnotationRect>? Rects, AnnotationCrop? Crop) ReadImageAnnotations(string imageFullPath)
    {
        try
        {
            var dataPath = GetAnnotationPath(imageFullPath);
            if (!File.Exists(dataPath))
                return (null, null);
            var json = File.ReadAllText(dataPath, Utf8NoBom);
            var doc = JsonSerializer.Deserialize<AnnotationFile>(json, Options);
            var rects = doc?.Rects is { Count: > 0 } ? doc.Rects : null;
            var crop = NormalizeCrop(doc?.Crop);
            return (rects, crop);
        }
        catch
        {
            return (null, null);
        }
    }

    public static string LoadImageAnnotations(string? rootDir, string? notePath, string? fileOrPath)
    {
        if (!TryResolveNotePath(rootDir, notePath, out _, out var fullNote))
            return Fail("invalid-path");
        if (!TryResolveAssetPath(fullNote, fileOrPath ?? "", out var fullImage))
            return Fail("invalid-asset");

        lock (Gate)
        {
            var (rects, crop) = ReadImageAnnotations(fullImage);
            return JsonSerializer.Serialize(new { ok = true, rects = rects ?? [], crop }, Options);
        }
    }

    public static string SaveImageAnnotations(string? rootDir, string? notePath, string? fileOrPath, string? dataJson)
    {
        if (!TryResolveNotePath(rootDir, notePath, out _, out var fullNote))
            return Fail("invalid-path");
        if (!TryResolveAssetPath(fullNote, fileOrPath ?? "", out var fullImage) || !File.Exists(fullImage))
            return Fail("invalid-asset");

        AnnotationFile? payload;
        try
        {
            payload = JsonSerializer.Deserialize<AnnotationFile>(dataJson ?? "{}", Options);
        }
        catch
        {
            return Fail("invalid-json");
        }

        var rects = (payload?.Rects ?? [])
            .Where(r => r != null && r.W > 0.0005 && r.H > 0.0005)
            .Select(r => new AnnotationRect
            {
                Id = string.IsNullOrWhiteSpace(r.Id) ? Guid.NewGuid().ToString("N")[..8] : r.Id,
                X = Math.Clamp(r.X, 0, 1),
                Y = Math.Clamp(r.Y, 0, 1),
                W = Math.Clamp(r.W, 0, 1),
                H = Math.Clamp(r.H, 0, 1),
                Color = string.IsNullOrWhiteSpace(r.Color) ? "#E23D3D" : r.Color.Trim(),
                StrokeWidth = Math.Clamp(r.StrokeWidth <= 0 ? 3 : r.StrokeWidth, 1, 16)
            })
            .ToList();

        var crop = NormalizeCrop(payload?.Crop);

        lock (Gate)
        {
            try
            {
                var dataPath = GetAnnotationPath(fullImage);
                if (rects.Count == 0 && crop == null)
                {
                    if (File.Exists(dataPath))
                        File.Delete(dataPath);
                }
                else
                {
                    var fileObj = new AnnotationFile { Version = 1, Rects = rects, Crop = crop };
                    var outJson = JsonSerializer.Serialize(fileObj, new JsonSerializerOptions
                    {
                        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
                        WriteIndented = true,
                        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull
                    });
                    var temp = dataPath + ".tmp";
                    File.WriteAllText(temp, outJson, Utf8NoBom);
                    File.Move(temp, dataPath, overwrite: true);
                }
                return JsonSerializer.Serialize(new { ok = true, rects, crop }, Options);
            }
            catch (Exception ex)
            {
                return Fail(ex.Message);
            }
        }
    }

    public static string ApplyImageEdits(string? rootDir, string? notePath, string? fileOrPath, string? base64)
    {
        if (!TryResolveNotePath(rootDir, notePath, out _, out var fullNote))
            return Fail("invalid-path");
        if (!TryResolveAssetPath(fullNote, fileOrPath ?? "", out var fullImage) || !File.Exists(fullImage))
            return Fail("invalid-asset");
        if (string.IsNullOrWhiteSpace(base64))
            return Fail("empty");

        byte[] bytes;
        try
        {
            var comma = base64.IndexOf(',');
            var raw = comma >= 0 ? base64[(comma + 1)..] : base64;
            bytes = Convert.FromBase64String(raw);
            if (bytes.Length == 0)
                return Fail("empty");
        }
        catch (Exception ex)
        {
            return Fail(ex.Message);
        }

        lock (Gate)
        {
            try
            {
                var temp = fullImage + ".tmp";
                File.WriteAllBytes(temp, bytes);
                File.Move(temp, fullImage, overwrite: true);

                var dataPath = GetAnnotationPath(fullImage);
                if (File.Exists(dataPath))
                    File.Delete(dataPath);

                return JsonSerializer.Serialize(new
                {
                    ok = true,
                    file = Path.GetFileName(fullImage),
                    path = fullImage
                }, Options);
            }
            catch (Exception ex)
            {
                return Fail(ex.Message);
            }
        }
    }

    private sealed class AnnotationFile
    {
        public int Version { get; set; } = 1;
        public List<AnnotationRect> Rects { get; set; } = [];
        public AnnotationCrop? Crop { get; set; }
    }

    private sealed class AnnotationCrop
    {
        public double X { get; set; }
        public double Y { get; set; }
        public double W { get; set; }
        public double H { get; set; }
    }

    private sealed class AnnotationRect
    {
        public string Id { get; set; } = "";
        public double X { get; set; }
        public double Y { get; set; }
        public double W { get; set; }
        public double H { get; set; }
        public string Color { get; set; } = "#E23D3D";
        public double StrokeWidth { get; set; } = 3;
    }

    private sealed class NoteBlock
    {
        public string Type { get; set; } = "text";
        public int Level { get; set; }
        public string Text { get; set; } = "";
        public int TabLevel { get; set; }
        public string Lang { get; set; } = "";
        public string File { get; set; } = "";
        public string Path { get; set; } = "";
        public List<AnnotationRect>? Rects { get; set; }
        public AnnotationCrop? Crop { get; set; }
        public List<List<string>>? Rows { get; set; }
        public string Syntax { get; set; } = "";
    }
}
