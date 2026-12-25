using System.IO;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Viewer.Host;

public sealed class ImageTagDef
{
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
}

public sealed class TaggedImageEntry
{
    public string Path { get; set; } = "";
    public List<string> Tags { get; set; } = [];
}

public sealed class TagStoreData
{
    public List<ImageTagDef> Tags { get; set; } = [];
    public List<TaggedImageEntry> Items { get; set; } = [];
}

internal static class ImageTagStore
{
    private static readonly object Gate = new();
    private static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        WriteIndented = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.Never
    };

    private static TagStoreData? _cache;

    public static string FilePath => AppPaths.TagsFile;

    public static string LoadJson()
    {
        lock (Gate)
        {
            var data = EnsureLoaded();
            return BuildStateJson(data);
        }
    }

    public static string CreateTag(string name)
    {
        var clean = (name ?? "").Trim();
        if (clean.Length == 0)
            return Json(new { ok = false, error = Localizer.T("tags.errEmpty") });
        if (clean.Length > 40)
            return Json(new { ok = false, error = Localizer.T("tags.errTooLong") });

        lock (Gate)
        {
            var data = EnsureLoaded();
            if (data.Tags.Any(t => string.Equals(t.Name, clean, StringComparison.OrdinalIgnoreCase)))
                return Json(new { ok = false, error = Localizer.T("tags.errExists") });

            var tag = new ImageTagDef
            {
                Id = Guid.NewGuid().ToString("N")[..12],
                Name = clean
            };
            data.Tags.Add(tag);
            Write(data);
            return Json(new { ok = true, tag, state = BuildStateObject(data) });
        }
    }

    public static string RenameTag(string id, string newName)
    {
        var clean = (newName ?? "").Trim();
        if (clean.Length == 0)
            return Json(new { ok = false, error = Localizer.T("tags.errEmpty") });
        if (clean.Length > 40)
            return Json(new { ok = false, error = Localizer.T("tags.errTooLong") });

        lock (Gate)
        {
            var data = EnsureLoaded();
            var tag = data.Tags.FirstOrDefault(t => t.Id == id);
            if (tag == null)
                return Json(new { ok = false, error = Localizer.T("tags.errNotFound") });
            if (data.Tags.Any(t => t.Id != id && string.Equals(t.Name, clean, StringComparison.OrdinalIgnoreCase)))
                return Json(new { ok = false, error = Localizer.T("tags.errExists") });

            tag.Name = clean;
            Write(data);
            return Json(new { ok = true, tag, state = BuildStateObject(data) });
        }
    }

    public static string DeleteTag(string id)
    {
        lock (Gate)
        {
            var data = EnsureLoaded();
            var removed = data.Tags.RemoveAll(t => t.Id == id);
            if (removed == 0)
                return Json(new { ok = false, error = Localizer.T("tags.errNotFound") });

            for (var i = data.Items.Count - 1; i >= 0; i--)
            {
                data.Items[i].Tags.RemoveAll(t => t == id);
                if (data.Items[i].Tags.Count == 0)
                    data.Items.RemoveAt(i);
            }

            Write(data);
            return Json(new { ok = true, state = BuildStateObject(data) });
        }
    }

    public static string SetImageTag(string json)
    {
        SetTagRequest? req;
        try
        {
            req = JsonSerializer.Deserialize<SetTagRequest>(json ?? "", Options);
        }
        catch
        {
            req = null;
        }

        if (req == null || string.IsNullOrWhiteSpace(req.TagId) || req.Paths == null || req.Paths.Count == 0)
            return Json(new { ok = false });

        lock (Gate)
        {
            var data = EnsureLoaded();
            if (!data.Tags.Any(t => t.Id == req.TagId))
                return Json(new { ok = false });

            var changed = false;
            foreach (var raw in req.Paths)
            {
                if (string.IsNullOrWhiteSpace(raw))
                    continue;
                string full;
                try
                {
                    full = Path.GetFullPath(raw);
                }
                catch
                {
                    continue;
                }

                if (!PathUtil.IsImage(full))
                    continue;

                var existing = data.Items.FirstOrDefault(item => string.Equals(item.Path, full, StringComparison.OrdinalIgnoreCase));
                if (req.Assigned)
                {
                    if (existing == null)
                    {
                        data.Items.Add(new TaggedImageEntry { Path = full, Tags = [req.TagId] });
                        changed = true;
                    }
                    else if (!existing.Tags.Contains(req.TagId))
                    {
                        existing.Tags.Add(req.TagId);
                        changed = true;
                    }
                }
                else if (existing != null)
                {
                    if (existing.Tags.Remove(req.TagId))
                        changed = true;
                    if (existing.Tags.Count == 0)
                        data.Items.Remove(existing);
                }
            }

            if (changed)
                Write(data);

            return Json(new { ok = true, state = BuildStateObject(data) });
        }
    }

    public static string FilterImages(string json)
    {
        FilterRequest? req;
        try
        {
            req = JsonSerializer.Deserialize<FilterRequest>(json ?? "", Options);
        }
        catch
        {
            req = null;
        }

        var tagIds = (req?.TagIds ?? []).Where(id => !string.IsNullOrWhiteSpace(id)).Distinct().ToList();
        if (tagIds.Count == 0)
            return Json(new { images = Array.Empty<object>(), pruned = false });

        lock (Gate)
        {
            var data = EnsureLoaded();
            var pruned = false;
            var matches = new List<TaggedImageEntry>();

            for (var i = data.Items.Count - 1; i >= 0; i--)
            {
                var item = data.Items[i];
                if (!tagIds.All(id => item.Tags.Contains(id)))
                    continue;

                if (!File.Exists(item.Path))
                {
                    data.Items.RemoveAt(i);
                    pruned = true;
                    continue;
                }

                matches.Add(item);
            }

            if (pruned)
                Write(data);

            matches.Sort((a, b) =>
            {
                var byName = PathUtil.NaturalCompare(Path.GetFileName(a.Path), Path.GetFileName(b.Path));
                return byName != 0 ? byName : PathUtil.NaturalCompare(a.Path, b.Path);
            });

            var images = matches.Select(item => new
            {
                name = Path.GetFileName(item.Path),
                path = item.Path
            }).ToList();

            return Json(new { images, pruned, state = pruned ? BuildStateObject(data) : null });
        }
    }

    public static void OnFileDeleted(string path)
    {
        if (string.IsNullOrWhiteSpace(path))
            return;
        string full;
        try { full = Path.GetFullPath(path); } catch { return; }

        lock (Gate)
        {
            var data = EnsureLoaded();
            var removed = data.Items.RemoveAll(item => string.Equals(item.Path, full, StringComparison.OrdinalIgnoreCase));
            if (removed > 0)
                Write(data);
        }
    }

    public static void OnDirectoryDeleted(string dirPath)
    {
        if (string.IsNullOrWhiteSpace(dirPath))
            return;
        string prefix;
        try { prefix = PathUtil.NormalizeDirectory(dirPath).TrimEnd('\\', '/') + Path.DirectorySeparatorChar; } catch { return; }

        lock (Gate)
        {
            var data = EnsureLoaded();
            var removed = data.Items.RemoveAll(item => item.Path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase));
            if (removed > 0)
                Write(data);
        }
    }

    public static void OnFileMoved(string oldPath, string newPath)
    {
        if (string.IsNullOrWhiteSpace(oldPath) || string.IsNullOrWhiteSpace(newPath))
            return;
        string oldFull, newFull;
        try
        {
            oldFull = Path.GetFullPath(oldPath);
            newFull = Path.GetFullPath(newPath);
        }
        catch
        {
            return;
        }

        lock (Gate)
        {
            var data = EnsureLoaded();
            var existing = data.Items.FirstOrDefault(item => string.Equals(item.Path, oldFull, StringComparison.OrdinalIgnoreCase));
            if (existing == null)
                return;

            var target = data.Items.FirstOrDefault(item => item != existing && string.Equals(item.Path, newFull, StringComparison.OrdinalIgnoreCase));
            if (target != null)
            {
                foreach (var tag in existing.Tags)
                {
                    if (!target.Tags.Contains(tag))
                        target.Tags.Add(tag);
                }
                data.Items.Remove(existing);
            }
            else
            {
                existing.Path = newFull;
            }

            Write(data);
        }
    }

    public static void OnDirectoryRenamedOrMoved(string oldDir, string newDir)
    {
        if (string.IsNullOrWhiteSpace(oldDir) || string.IsNullOrWhiteSpace(newDir))
            return;
        string oldPrefix, newPrefix;
        try
        {
            oldPrefix = PathUtil.NormalizeDirectory(oldDir).TrimEnd('\\', '/') + Path.DirectorySeparatorChar;
            newPrefix = PathUtil.NormalizeDirectory(newDir).TrimEnd('\\', '/') + Path.DirectorySeparatorChar;
        }
        catch
        {
            return;
        }

        if (string.Equals(oldPrefix, newPrefix, StringComparison.Ordinal))
            return;

        lock (Gate)
        {
            var data = EnsureLoaded();
            var changed = false;
            foreach (var item in data.Items)
            {
                if (item.Path.StartsWith(oldPrefix, StringComparison.OrdinalIgnoreCase))
                {
                    item.Path = newPrefix + item.Path[oldPrefix.Length..];
                    changed = true;
                }
            }

            if (changed)
                Write(data);
        }
    }

    private static TagStoreData EnsureLoaded()
    {
        if (_cache != null)
            return _cache;

        try
        {
            if (File.Exists(FilePath))
                _cache = JsonSerializer.Deserialize<TagStoreData>(File.ReadAllText(FilePath), Options) ?? new TagStoreData();
            else
                _cache = new TagStoreData();
        }
        catch
        {
            _cache = new TagStoreData();
        }

        _cache.Tags ??= [];
        _cache.Items ??= [];
        var validIds = new HashSet<string>(_cache.Tags.Where(t => !string.IsNullOrWhiteSpace(t.Id)).Select(t => t.Id));
        for (var i = _cache.Items.Count - 1; i >= 0; i--)
        {
            var item = _cache.Items[i];
            if (item == null || string.IsNullOrWhiteSpace(item.Path))
            {
                _cache.Items.RemoveAt(i);
                continue;
            }
            item.Tags = (item.Tags ?? []).Where(validIds.Contains).Distinct().ToList();
            if (item.Tags.Count == 0)
                _cache.Items.RemoveAt(i);
        }

        return _cache;
    }

    private static object BuildStateObject(TagStoreData data)
    {
        var assignments = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);
        var counts = new Dictionary<string, int>();
        foreach (var tag in data.Tags)
            counts[tag.Id] = 0;

        foreach (var item in data.Items)
        {
            var key = item.Path.TrimEnd('\\', '/').ToLowerInvariant();
            assignments[key] = item.Tags.ToList();
            foreach (var id in item.Tags)
            {
                if (counts.TryGetValue(id, out var c))
                    counts[id] = c + 1;
            }
        }

        var tags = data.Tags.Select(t => new
        {
            id = t.Id,
            name = t.Name,
            count = counts.TryGetValue(t.Id, out var c) ? c : 0
        }).ToList();

        return new { tags, assignments };
    }

    private static string BuildStateJson(TagStoreData data) => Json(BuildStateObject(data));

    private static void Write(TagStoreData data)
    {
        var directory = Path.GetDirectoryName(FilePath)!;
        Directory.CreateDirectory(directory);
        var temp = FilePath + ".tmp";
        File.WriteAllText(temp, JsonSerializer.Serialize(data, Options));
        File.Move(temp, FilePath, overwrite: true);
    }

    private static string Json<T>(T value) => JsonSerializer.Serialize(value, Options);

    private sealed class SetTagRequest
    {
        public List<string> Paths { get; set; } = [];
        public string TagId { get; set; } = "";
        public bool Assigned { get; set; }
    }

    private sealed class FilterRequest
    {
        public List<string> TagIds { get; set; } = [];
    }
}
