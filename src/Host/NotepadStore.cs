using System.Globalization;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Windows;

namespace Viewer.Host;

internal static partial class NotepadStore
{
    private static readonly object Gate = new();
    private static readonly UTF8Encoding Utf8NoBom = new(encoderShouldEmitUTF8Identifier: false);
    private static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.Never
    };

    private const string AlbumSuffix = ".photo-album";

    public static event Action<string, string>? NoteChanged;
    public static event Action? TreeChanged;

    private static void NotifyTreeChanged()
    {
        TreeChanged?.Invoke();
    }

    public static string LoadNoteJson(string? rootDir, string? notePath)
    {
        if (!TryResolveNotePath(rootDir, notePath, out var root, out var fullNote))
            return Fail("invalid-path");

        lock (Gate)
        {
            try
            {
                if (!NoteExists(fullNote))
                    return Fail("missing-note");

                var physical = ResolvePhysicalPath(fullNote);
                var blocks = Parse(fullNote, File.ReadAllText(physical, Utf8NoBom));
                var hasImages = blocks.Any(b => b.Type == "image");
                NormalizeLocation(fullNote, hasImages);
                CleanupUnusedAssets(fullNote, blocks);

                return JsonSerializer.Serialize(new
                {
                    ok = true,
                    rootDir = root,
                    notePath = fullNote,
                    name = Path.GetFileNameWithoutExtension(fullNote),
                    blocks
                }, Options);
            }
            catch (Exception ex)
            {
                return Fail(ex.Message);
            }
        }
    }

    public static string SaveNoteJson(string json)
    {
        SavePayload? payload;
        try
        {
            payload = JsonSerializer.Deserialize<SavePayload>(json ?? "", Options);
        }
        catch
        {
            return Fail("invalid-json");
        }

        if (payload == null || !TryResolveNotePath(payload.RootDir, payload.NotePath, out _, out var fullNote))
            return Fail("invalid-path");

        lock (Gate)
        {
            try
            {
                var parent = Path.GetDirectoryName(fullNote);
                if (string.IsNullOrEmpty(parent) || !Directory.Exists(parent))
                    return Fail("missing-dir");

                var blocks = payload.Blocks ?? [];
                var plainText = payload.PlainText;
                var hasImages = !plainText && blocks.Any(b => b.Type == "image");
                if (!plainText)
                {
                    NormalizeLocation(fullNote, hasImages);
                    if (hasImages)
                        RestoreMissingAssetsFromTrash(fullNote, blocks);
                }
                var physical = hasImages ? GetInnerNotePath(fullNote) : fullNote;
                var physicalParent = Path.GetDirectoryName(physical);
                if (!string.IsNullOrEmpty(physicalParent))
                    Directory.CreateDirectory(physicalParent);

                var frontmatterAdded = false;
                var body = Serialize(blocks);
                var content = plainText
                    ? body
                    : PrependFrontmatter(BuildFrontmatterForSave(physical, out frontmatterAdded), body);
                var temp = physical + ".tmp";
                File.WriteAllText(temp, content, Utf8NoBom);
                File.Move(temp, physical, overwrite: true);

                if (!plainText)
                    CleanupUnusedAssets(fullNote, blocks);

                var sourceWindowId = payload.SourceWindowId ?? "";
                NoteChanged?.Invoke(fullNote, sourceWindowId);

                return JsonSerializer.Serialize(new
                {
                    ok = true,
                    notePath = fullNote,
                    updatedAt = DateTimeOffset.Now.ToUnixTimeMilliseconds(),
                    frontmatterAdded
                }, Options);
            }
            catch (Exception ex)
            {
                return Fail(ex.Message);
            }
        }
    }

    public static string CreateNote(string? rootDir, string? parentDir, string? name)
    {
        if (!TryNormalizeRoot(rootDir, out var root))
            return Fail("no-root");

        var targetParent = string.IsNullOrWhiteSpace(parentDir) ? root : parentDir;
        if (!TryResolveInsideRoot(root, targetParent, out var fullParent) || !Directory.Exists(fullParent))
            return Fail("invalid-path");

        var timestampName = string.Equals(name, "__timestamp__", StringComparison.Ordinal);
        var autoName = !timestampName && (string.IsNullOrWhiteSpace(name) || name == "__auto__");
        string cleanName = "";
        if (autoName)
        {
            cleanName = Localizer.T("notepad.untitled");
            if (string.IsNullOrWhiteSpace(cleanName))
                cleanName = "Untitled";
        }
        else if (!timestampName && !TryCleanItemName(name, out cleanName))
        {
            return Fail("invalid-name");
        }

        string createdResult;
        lock (Gate)
        {
            try
            {
                string filePath;
                if (timestampName)
                {
                    (cleanName, filePath) = AllocateTimestampNotePath(fullParent, DateTime.Now);
                }
                else
                {
                    if (autoName)
                    {
                        var candidate = cleanName;
                        var index = 2;
                        while (NoteExists(Path.GetFullPath(Path.Combine(fullParent, candidate + ".txt"))))
                        {
                            candidate = $"{cleanName} {index}";
                            index++;
                        }
                        cleanName = candidate;
                    }

                    filePath = Path.GetFullPath(Path.Combine(fullParent, cleanName + ".txt"));
                    if (NoteExists(filePath))
                        return Fail("exists");
                }

                var initialContent = PrependFrontmatter(
                    [$"create-time: {DateTime.Now.ToString(CreateTimeFormat, CultureInfo.InvariantCulture)}"],
                    "");
                File.WriteAllText(filePath, initialContent, Utf8NoBom);
                createdResult = JsonSerializer.Serialize(new
                {
                    ok = true,
                    path = filePath,
                    name = cleanName
                }, Options);
            }
            catch (Exception ex)
            {
                return Fail(ex.Message);
            }
        }

        NotifyTreeChanged();
        return createdResult;
    }

    public static string GetImageNoteInfo(string? rootDir, string? imagePath)
    {
        if (!TryResolveImageNotePath(rootDir, imagePath, out _, out var notePath))
            return Fail("invalid-path");

        lock (Gate)
        {
            return JsonSerializer.Serialize(new
            {
                ok = true,
                exists = NoteExists(notePath),
                notePath
            }, Options);
        }
    }

    public static string EnsureImageNote(string? rootDir, string? imagePath, bool plainText = false)
    {
        if (!TryResolveImageNotePath(rootDir, imagePath, out _, out var notePath))
            return Fail("invalid-path");

        lock (Gate)
        {
            try
            {
                var existed = NoteExists(notePath);
                if (!existed)
                {
                    var initialContent = plainText
                        ? ""
                        : PrependFrontmatter(
                            [$"create-time: {DateTime.Now.ToString(CreateTimeFormat, CultureInfo.InvariantCulture)}"],
                            "");
                    File.WriteAllText(notePath, initialContent, Utf8NoBom);
                }

                return JsonSerializer.Serialize(new
                {
                    ok = true,
                    created = !existed,
                    notePath
                }, Options);
            }
            catch (Exception ex)
            {
                return Fail(ex.Message);
            }
        }
    }

    private static bool TryResolveImageNotePath(string? rootDir, string? imagePath, out string root, out string notePath)
    {
        root = "";
        notePath = "";
        if (!TryNormalizeRoot(rootDir, out root))
            return false;
        if (string.IsNullOrWhiteSpace(imagePath))
            return false;
        if (!TryResolveInsideRoot(root, imagePath, out var fullImage) || !File.Exists(fullImage))
            return false;

        var parent = Path.GetDirectoryName(fullImage);
        var stem = Path.GetFileNameWithoutExtension(fullImage);
        if (string.IsNullOrEmpty(parent) || string.IsNullOrEmpty(stem))
            return false;

        notePath = Path.GetFullPath(Path.Combine(parent, stem + ".txt"));
        return true;
    }

    public static bool NoteExists(string logicalFullPath)
    {
        return File.Exists(logicalFullPath) || File.Exists(GetInnerNotePath(logicalFullPath));
    }

    private static string GetInnerNotePath(string logicalFullPath)
    {
        return Path.GetFullPath(Path.Combine(GetNoteAssetDir(logicalFullPath), Path.GetFileName(logicalFullPath)));
    }

    private static string ResolvePhysicalPath(string logicalFullPath)
    {
        var inner = GetInnerNotePath(logicalFullPath);
        return File.Exists(inner) ? inner : logicalFullPath;
    }

    private static void NormalizeLocation(string logicalFullPath, bool hasImages)
    {
        var outer = logicalFullPath;
        var inner = GetInnerNotePath(logicalFullPath);
        var assetDir = GetNoteAssetDir(logicalFullPath);

        if (hasImages)
        {
            Directory.CreateDirectory(assetDir);
            if (File.Exists(outer))
            {
                if (File.Exists(inner))
                {
                    try { File.Delete(outer); } catch { }
                }
                else
                {
                    File.Move(outer, inner);
                }
            }
        }
        else
        {
            if (File.Exists(inner))
            {
                File.Move(inner, outer, overwrite: true);
            }
        }
    }

    private static string GetNoteAssetDir(string fullNote)
    {
        var dir = Path.GetDirectoryName(fullNote)!;
        var stem = Path.GetFileNameWithoutExtension(fullNote);
        return Path.GetFullPath(Path.Combine(dir, stem + ".note"));
    }

    private static string NormalizeFileName(string raw)
    {
        var clean = (raw ?? "").Trim().Replace('\\', '/');
        var fileName = Path.GetFileName(clean);
        return string.IsNullOrWhiteSpace(fileName) ? "" : fileName;
    }

    private static bool TryResolveAssetPath(string fullNote, string? fileOrPath, out string fullPath)
    {
        fullPath = "";
        if (string.IsNullOrWhiteSpace(fileOrPath))
            return false;

        try
        {
            var assetsDir = GetNoteAssetDir(fullNote);
            var trimmed = fileOrPath.Trim();
            string candidate;
            if (Path.IsPathRooted(trimmed))
            {
                candidate = Path.GetFullPath(trimmed);
            }
            else
            {
                var fileName = NormalizeFileName(trimmed);
                if (string.IsNullOrEmpty(fileName))
                    return false;
                candidate = Path.GetFullPath(Path.Combine(assetsDir, fileName));
            }

            var assetsRoot = assetsDir.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            if (!candidate.StartsWith(assetsRoot, StringComparison.OrdinalIgnoreCase))
                return false;

            fullPath = candidate;
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static bool TryNormalizeRoot(string? rootDir, out string normalized)
    {
        normalized = "";
        if (string.IsNullOrWhiteSpace(rootDir))
            return false;
        try
        {
            var full = Path.GetFullPath(rootDir.Trim());
            if (!Directory.Exists(full))
                return false;
            normalized = full;
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static bool TryResolveInsideRoot(string normalizedRoot, string? targetPath, out string fullPath)
    {
        fullPath = "";
        if (string.IsNullOrWhiteSpace(targetPath))
            return false;

        try
        {
            var candidate = Path.GetFullPath(targetPath.Trim());
            var rootPrefix = normalizedRoot.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            if (!string.Equals(candidate, normalizedRoot.TrimEnd(Path.DirectorySeparatorChar), StringComparison.OrdinalIgnoreCase)
                && !candidate.StartsWith(rootPrefix, StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }
            fullPath = candidate;
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static bool TryResolveNotePath(string? rootDir, string? notePath, out string normalizedRoot, out string fullNote)
    {
        fullNote = "";
        if (!TryNormalizeRoot(rootDir, out normalizedRoot))
            return false;
        if (!TryResolveInsideRoot(normalizedRoot, notePath, out fullNote))
            return false;
        return fullNote.EndsWith(".txt", StringComparison.OrdinalIgnoreCase);
    }

    private static bool TryCleanItemName(string? name, out string cleanName)
    {
        cleanName = (name ?? "").Trim();
        if (string.IsNullOrEmpty(cleanName) || cleanName == "." || cleanName == "..")
            return false;
        if (cleanName.EndsWith(".note", StringComparison.OrdinalIgnoreCase)
            || cleanName.EndsWith(AlbumSuffix, StringComparison.OrdinalIgnoreCase))
            return false;
        if (cleanName.EndsWith(".txt", StringComparison.OrdinalIgnoreCase))
            cleanName = cleanName[..^4].Trim();
        if (string.IsNullOrEmpty(cleanName))
            return false;
        var invalid = Path.GetInvalidFileNameChars();
        return cleanName.IndexOfAny(invalid) < 0;
    }

    private static Task<string> OnUi(Func<string> work)
    {
        var dispatcher = Application.Current.Dispatcher;
        if (dispatcher.CheckAccess())
            return Task.FromResult(work());
        return dispatcher.InvokeAsync(work).Task;
    }

    private static Task<bool> OnUiBool(Func<bool> work)
    {
        var dispatcher = Application.Current.Dispatcher;
        if (dispatcher.CheckAccess())
            return Task.FromResult(work());
        return dispatcher.InvokeAsync(work).Task;
    }

    private static string Fail(string reason) =>
        JsonSerializer.Serialize(new { ok = false, reason }, Options);

    private sealed class SavePayload
    {
        public string? RootDir { get; set; }
        public string? NotePath { get; set; }
        public string? SourceWindowId { get; set; }
        public bool PlainText { get; set; }
        public List<NoteBlock>? Blocks { get; set; }
    }
}
