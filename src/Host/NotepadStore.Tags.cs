using System.IO;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Viewer.Host;

internal static partial class NotepadStore
{
    private const string TagsFileName = "tags.json";
    private static readonly Regex HexColorRegex = new(@"^#[0-9a-fA-F]{6}$", RegexOptions.Compiled);

    private sealed class NoteTagDef
    {
        public string Name { get; set; } = "";
        public string? Color { get; set; }
    }

    private sealed class NoteTagsFileModel
    {
        public int Version { get; set; } = 1;
        public List<NoteTagDef> Tags { get; set; } = [];
    }

    private static string GetTagsFilePath(string root) =>
        Path.Combine(GetNoteDataDir(root), TagsFileName);

    private static string? NormalizeTagColor(string? color)
    {
        if (string.IsNullOrWhiteSpace(color))
            return null;
        var trimmed = color.Trim();
        return HexColorRegex.IsMatch(trimmed) ? trimmed.ToUpperInvariant() : null;
    }

    private static List<NoteTagDef> ReadTagsLocked(string root)
    {
        var path = GetTagsFilePath(root);
        if (!File.Exists(path))
            return [];

        try
        {
            var raw = File.ReadAllText(path, Utf8NoBom);
            var model = JsonSerializer.Deserialize<NoteTagsFileModel>(raw, Options);
            if (model?.Tags == null)
                return [];

            var result = new List<NoteTagDef>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var item in model.Tags)
            {
                var name = (item?.Name ?? "").Trim();
                if (string.IsNullOrEmpty(name) || !seen.Add(name))
                    continue;
                result.Add(new NoteTagDef
                {
                    Name = name,
                    Color = NormalizeTagColor(item?.Color)
                });
            }
            return result;
        }
        catch
        {
            return [];
        }
    }

    private static void WriteTagsLocked(string root, List<NoteTagDef> tags)
    {
        var dataDir = GetNoteDataDir(root);
        var path = GetTagsFilePath(root);

        if (tags.Count == 0)
        {
            if (File.Exists(path))
            {
                try { File.Delete(path); } catch { }
            }
            return;
        }

        if (!Directory.Exists(dataDir))
        {
            var dirInfo = Directory.CreateDirectory(dataDir);
            try { dirInfo.Attributes |= FileAttributes.Hidden; } catch { }
        }

        var model = new NoteTagsFileModel
        {
            Version = 1,
            Tags = tags
        };
        var json = JsonSerializer.Serialize(model, new JsonSerializerOptions(Options) { WriteIndented = true });
        var temp = path + ".tmp";
        File.WriteAllText(temp, json, Utf8NoBom);
        File.Move(temp, path, overwrite: true);
    }

    private static IEnumerable<(string LogicalPath, string PhysicalPath, string Name)> EnumerateAllNotes(string root)
    {
        var stack = new Stack<string>();
        stack.Push(root);

        while (stack.Count > 0)
        {
            var dir = stack.Pop();
            var seenLogical = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            IEnumerable<string> subDirs;
            try { subDirs = Directory.EnumerateDirectories(dir); }
            catch { continue; }

            foreach (var sub in subDirs)
            {
                var info = new DirectoryInfo(sub);
                if ((info.Attributes & (FileAttributes.Hidden | FileAttributes.System)) != 0)
                    continue;
                if (string.Equals(info.Name, NoteDataDirName, StringComparison.OrdinalIgnoreCase))
                    continue;
                if (info.Name.EndsWith(AlbumSuffix, StringComparison.OrdinalIgnoreCase))
                    continue;

                if (info.Name.EndsWith(".note", StringComparison.OrdinalIgnoreCase))
                {
                    var stem = info.Name[..^5];
                    if (!string.IsNullOrEmpty(stem))
                    {
                        var innerTxt = Path.Combine(info.FullName, stem + ".txt");
                        if (File.Exists(innerTxt))
                        {
                            var logicalPath = Path.GetFullPath(Path.Combine(dir, stem + ".txt"));
                            if (seenLogical.Add(logicalPath))
                                yield return (logicalPath, innerTxt, stem);
                        }
                    }
                    continue;
                }

                stack.Push(info.FullName);
            }

            IEnumerable<string> files;
            try { files = Directory.EnumerateFiles(dir, "*.txt"); }
            catch { continue; }

            foreach (var file in files)
            {
                var info = new FileInfo(file);
                if ((info.Attributes & (FileAttributes.Hidden | FileAttributes.System)) != 0)
                    continue;
                var logicalPath = Path.GetFullPath(info.FullName);
                if (!seenLogical.Add(logicalPath))
                    continue;
                yield return (logicalPath, info.FullName, Path.GetFileNameWithoutExtension(info.Name));
            }
        }
    }

    private static bool RewritePhysicalNoteTags(string physicalPath, Func<List<string>, List<string>?> transform)
    {
        if (!File.Exists(physicalPath))
            return false;

        try
        {
            var raw = File.ReadAllText(physicalPath, Utf8NoBom);
            var hasFm = TryExtractFrontmatter(raw, out var fmLines, out var body);
            var currentTags = new List<string>();
            var tagsLineIdx = -1;

            if (hasFm)
            {
                for (var i = 0; i < fmLines.Count; i++)
                {
                    var colon = fmLines[i].IndexOf(':');
                    if (colon > 0 && string.Equals(fmLines[i][..colon].Trim(), "tags", StringComparison.OrdinalIgnoreCase))
                    {
                        tagsLineIdx = i;
                        currentTags = ParseTagsFrontmatterValue(fmLines[i][(colon + 1)..]);
                        break;
                    }
                }
            }

            var nextTags = transform(currentTags);
            if (nextTags == null)
                return false;

            if (!hasFm)
            {
                fmLines = BuildFrontmatterForSave(physicalPath, out _);
            }

            if (nextTags.Count == 0)
            {
                if (tagsLineIdx >= 0 && tagsLineIdx < fmLines.Count)
                    fmLines.RemoveAt(tagsLineIdx);
            }
            else
            {
                var formatted = FormatTagsFrontmatterLine(nextTags);
                if (tagsLineIdx >= 0 && tagsLineIdx < fmLines.Count)
                    fmLines[tagsLineIdx] = formatted;
                else
                    fmLines.Add(formatted);
            }

            var updated = PrependFrontmatter(fmLines, body);
            var temp = physicalPath + ".tmp";
            File.WriteAllText(temp, updated, Utf8NoBom);
            File.Move(temp, physicalPath, overwrite: true);
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static void SyncRenamedOrDeletedTagAcrossVaultLocked(string root, string oldName, string? newName)
    {
        foreach (var (_, physicalPath, _) in EnumerateAllNotes(root))
        {
            // Fast check: only read frontmatter header lines first.
            var (_, existingTags) = TryReadFrontmatterMeta(physicalPath);
            if (existingTags.Count == 0)
                continue;
            if (!existingTags.Any(t => string.Equals(t, oldName, StringComparison.OrdinalIgnoreCase)))
                continue;

            RewritePhysicalNoteTags(physicalPath, current =>
            {
                var next = new List<string>(current.Count);
                var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                var changed = false;
                foreach (var t in current)
                {
                    if (string.Equals(t, oldName, StringComparison.OrdinalIgnoreCase))
                    {
                        changed = true;
                        if (!string.IsNullOrEmpty(newName) && seen.Add(newName))
                            next.Add(newName);
                    }
                    else if (seen.Add(t))
                    {
                        next.Add(t);
                    }
                }
                return changed ? next : null;
            });
        }
    }

    public static string GetTagsJson(string? rootDir)
    {
        if (!TryNormalizeRoot(rootDir, out var root))
            return Fail("no-root");

        lock (Gate)
        {
            var tags = ReadTagsLocked(root);
            return JsonSerializer.Serialize(new { ok = true, tags }, Options);
        }
    }

    public static string CreateTag(string? rootDir, string? name, string? color)
    {
        if (!TryNormalizeRoot(rootDir, out var root))
            return Fail("no-root");

        var trimmed = (name ?? "").Trim();
        if (string.IsNullOrEmpty(trimmed))
            return Fail("empty-name");

        var normColor = NormalizeTagColor(color);
        lock (Gate)
        {
            var tags = ReadTagsLocked(root);
            if (tags.Any(t => string.Equals(t.Name, trimmed, StringComparison.OrdinalIgnoreCase)))
                return Fail("exists");

            tags.Add(new NoteTagDef { Name = trimmed, Color = normColor });
            WriteTagsLocked(root, tags);
            NotifyTreeChanged();
            return JsonSerializer.Serialize(new { ok = true, tags }, Options);
        }
    }

    public static string UpdateTag(string? rootDir, string? oldName, string? newName, string? color)
    {
        if (!TryNormalizeRoot(rootDir, out var root))
            return Fail("no-root");

        var prev = (oldName ?? "").Trim();
        var next = (newName ?? "").Trim();
        if (string.IsNullOrEmpty(prev) || string.IsNullOrEmpty(next))
            return Fail("empty-name");

        var normColor = NormalizeTagColor(color);
        lock (Gate)
        {
            var tags = ReadTagsLocked(root);
            var idx = tags.FindIndex(t => string.Equals(t.Name, prev, StringComparison.OrdinalIgnoreCase));
            if (idx < 0)
                return Fail("not-found");

            if (!string.Equals(prev, next, StringComparison.OrdinalIgnoreCase)
                && tags.Any(t => string.Equals(t.Name, next, StringComparison.OrdinalIgnoreCase)))
                return Fail("exists");

            var renamed = !string.Equals(tags[idx].Name, next, StringComparison.Ordinal);
            var oldExact = tags[idx].Name;
            tags[idx] = new NoteTagDef { Name = next, Color = normColor };
            WriteTagsLocked(root, tags);

            if (renamed)
                SyncRenamedOrDeletedTagAcrossVaultLocked(root, oldExact, next);

            NotifyTreeChanged();
            return JsonSerializer.Serialize(new { ok = true, tags }, Options);
        }
    }

    public static string DeleteTag(string? rootDir, string? name)
    {
        if (!TryNormalizeRoot(rootDir, out var root))
            return Fail("no-root");

        var trimmed = (name ?? "").Trim();
        if (string.IsNullOrEmpty(trimmed))
            return Fail("empty-name");

        lock (Gate)
        {
            var tags = ReadTagsLocked(root);
            var idx = tags.FindIndex(t => string.Equals(t.Name, trimmed, StringComparison.OrdinalIgnoreCase));
            if (idx < 0)
                return JsonSerializer.Serialize(new { ok = true, tags }, Options);

            var exactName = tags[idx].Name;
            tags.RemoveAt(idx);
            WriteTagsLocked(root, tags);
            SyncRenamedOrDeletedTagAcrossVaultLocked(root, exactName, null);
            NotifyTreeChanged();
            return JsonSerializer.Serialize(new { ok = true, tags }, Options);
        }
    }

    public static string SetNoteTags(string? rootDir, string? notePathsJson, string? tagName, bool add)
    {
        if (!TryNormalizeRoot(rootDir, out var root))
            return Fail("no-root");

        var tag = (tagName ?? "").Trim();
        if (string.IsNullOrEmpty(tag))
            return Fail("empty-name");

        List<string> notePaths;
        try
        {
            notePaths = JsonSerializer.Deserialize<List<string>>(notePathsJson ?? "[]", Options) ?? [];
        }
        catch
        {
            return Fail("invalid-paths");
        }

        if (notePaths.Count == 0)
            return JsonSerializer.Serialize(new { ok = true, updated = 0 }, Options);

        lock (Gate)
        {
            var updated = 0;
            foreach (var rawPath in notePaths)
            {
                if (!TryResolveNotePath(root, rawPath, out _, out var fullNote))
                    continue;
                var physical = ResolvePhysicalPath(fullNote);
                if (!File.Exists(physical))
                    continue;

                var didChange = RewritePhysicalNoteTags(physical, current =>
                {
                    var has = current.Any(t => string.Equals(t, tag, StringComparison.OrdinalIgnoreCase));
                    if (add)
                    {
                        if (has) return null;
                        var next = new List<string>(current) { tag };
                        return next;
                    }
                    else
                    {
                        if (!has) return null;
                        return current.Where(t => !string.Equals(t, tag, StringComparison.OrdinalIgnoreCase)).ToList();
                    }
                });

                if (didChange)
                    updated++;
            }

            if (updated > 0)
                NotifyTreeChanged();

            return JsonSerializer.Serialize(new { ok = true, updated }, Options);
        }
    }

    public static string FilterNotesByTags(string? rootDir, string? tagNamesJson)
    {
        if (!TryNormalizeRoot(rootDir, out var root))
            return Fail("no-root");

        List<string> required;
        try
        {
            required = (JsonSerializer.Deserialize<List<string>>(tagNamesJson ?? "[]", Options) ?? [])
                .Select(s => (s ?? "").Trim())
                .Where(s => !string.IsNullOrEmpty(s))
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
        }
        catch
        {
            return Fail("invalid-tags");
        }

        if (required.Count == 0)
            return JsonSerializer.Serialize(new { ok = true, notes = Array.Empty<TreeNoteItem>() }, Options);

        lock (Gate)
        {
            var notes = new List<TreeNoteItem>();
            foreach (var (logicalPath, physicalPath, name) in EnumerateAllNotes(root))
            {
                var (createdAt, noteTags) = TryReadFrontmatterMeta(physicalPath);
                if (noteTags.Count < required.Count)
                    continue;

                var matchesAll = required.All(req =>
                    noteTags.Any(nt => string.Equals(nt, req, StringComparison.OrdinalIgnoreCase)));
                if (!matchesAll)
                    continue;

                var info = new FileInfo(physicalPath);
                notes.Add(new TreeNoteItem
                {
                    Name = name,
                    Path = logicalPath,
                    UpdatedAt = new DateTimeOffset(info.LastWriteTimeUtc).ToUnixTimeMilliseconds(),
                    CreatedAt = createdAt,
                    Tags = noteTags
                });
            }

            notes.Sort((a, b) =>
            {
                var aHas = a.CreatedAt.HasValue;
                var bHas = b.CreatedAt.HasValue;
                if (aHas != bHas)
                    return aHas ? 1 : -1;
                if (aHas && bHas)
                {
                    var cmp = a.CreatedAt!.Value.CompareTo(b.CreatedAt!.Value);
                    if (cmp != 0)
                        return cmp;
                }
                return PathUtil.NaturalCompare(a.Name, b.Name);
            });

            return JsonSerializer.Serialize(new { ok = true, notes }, Options);
        }
    }
}
