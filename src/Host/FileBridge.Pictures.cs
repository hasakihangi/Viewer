namespace Viewer.Host;

public sealed partial class FileBridge
{
    public Task<string> listDirectory(string path) => Task.Run(() => ListDirectory(path));

    public Task<string> neighborImage(string directoryPath, int direction) => Task.Run(() => NeighborImage(directoryPath, direction));

    public Task<string> neighborImageScoped(string directoryPath, int direction, string rootPath) => Task.Run(() => NeighborImageScoped(directoryPath, direction, rootPath));

    public Task<string> deleteImage(string path) => Task.Run(() => DeleteImage(path));

    public Task<string> createFolder(string directory, string name) => Task.Run(() => ImageClipboard.CreateFolder(directory, name));

    public Task<string> renameFolder(string path, string newName) => Task.Run(() => ImageClipboard.RenameFolder(path, newName));

    public Task<string> loadTags() => Task.Run(ImageTagStore.LoadJson);

    public Task<string> createTag(string name) => Task.Run(() => ImageTagStore.CreateTag(name));

    public Task<string> renameTag(string id, string newName) => Task.Run(() => ImageTagStore.RenameTag(id, newName));

    public Task<string> deleteTag(string id) => Task.Run(() => ImageTagStore.DeleteTag(id));

    public Task<string> setImageTag(string json) => Task.Run(() => ImageTagStore.SetImageTag(json));

    public Task<string> filterImagesByTags(string json) => Task.Run(() => ImageTagStore.FilterImages(json));

    public Task<string> stageImages(string json) => ImageClipboard.Stage(json);

    public Task<string> clipboardKind() => ImageClipboard.Kind();

    public Task<string> pasteImages(string directory) => ImageClipboard.Paste(directory);

    public Task<string> moveInto(string json) => ImageClipboard.MoveInto(json);

    public Task<string> copyInto(string json) => ImageClipboard.CopyInto(json);

    private static string NeighborImage(string directoryPath, int direction)
    {
        if (direction != 1 && direction != -1)
            return Json(new { });

        string current;
        try
        {
            current = PathUtil.NormalizeDirectory(directoryPath);
        }
        catch
        {
            return Json(new { });
        }

        var parent = PathUtil.Parent(current);
        if (string.IsNullOrEmpty(parent) || !Directory.Exists(parent))
            return Json(new { });

        List<string> siblings;
        try
        {
            siblings = Directory.EnumerateDirectories(parent).ToList();
        }
        catch
        {
            return Json(new { });
        }

        siblings.Sort((a, b) => PathUtil.NaturalCompare(Path.GetFileName(a), Path.GetFileName(b)));
        var index = siblings.FindIndex(dir =>
            string.Equals(PathUtil.NormalizeDirectory(dir), current, StringComparison.OrdinalIgnoreCase));
        if (index < 0)
            return Json(new { });

        for (var i = index + direction; i >= 0 && i < siblings.Count; i += direction)
        {
            var image = EdgeImage(siblings[i], direction);
            if (image == null)
                continue;
            return Json(new
            {
                folder = PathUtil.NormalizeDirectory(siblings[i]),
                path = image,
                name = Path.GetFileName(image)
            });
        }

        return Json(new { });
    }

    private static string NeighborImageScoped(string directoryPath, int direction, string rootPath)
    {
        if (direction != 1 && direction != -1)
            return Json(new { });

        string current;
        string root;
        try
        {
            current = PathUtil.NormalizeDirectory(directoryPath);
            root = PathUtil.NormalizeDirectory(rootPath);
        }
        catch
        {
            return Json(new { });
        }

        if (!Directory.Exists(root))
            return Json(new { });

        var orderedDirs = new List<string>();
        CollectDirectoriesInOrder(root, orderedDirs);

        var index = orderedDirs.FindIndex(dir =>
            string.Equals(dir, current, StringComparison.OrdinalIgnoreCase));
        if (index < 0)
            return Json(new { });

        for (var i = index + direction; i >= 0 && i < orderedDirs.Count; i += direction)
        {
            var image = EdgeImage(orderedDirs[i], direction);
            if (image == null)
                continue;
            return Json(new
            {
                folder = orderedDirs[i],
                path = image,
                name = Path.GetFileName(image)
            });
        }

        return Json(new { });
    }

    private static void CollectDirectoriesInOrder(string dir, List<string> result)
    {
        string norm;
        try
        {
            norm = PathUtil.NormalizeDirectory(dir);
        }
        catch
        {
            return;
        }
        result.Add(norm);

        List<string> children;
        try
        {
            children = Directory.EnumerateDirectories(norm).ToList();
        }
        catch
        {
            return;
        }

        children.Sort((a, b) => PathUtil.NaturalCompare(Path.GetFileName(a), Path.GetFileName(b)));
        foreach (var child in children)
        {
            try
            {
                var info = new DirectoryInfo(child);
                if ((info.Attributes & FileAttributes.ReparsePoint) != 0)
                    continue;
                if (info.Name.EndsWith(".note", StringComparison.OrdinalIgnoreCase))
                    continue;
            }
            catch
            {
                continue;
            }
            CollectDirectoriesInOrder(child, result);
        }
    }

    private static string? EdgeImage(string directory, int direction)
    {
        var images = new List<string>();
        try
        {
            foreach (var file in Directory.EnumerateFiles(directory))
            {
                try
                {
                    if (PathUtil.IsImage(file))
                        images.Add(file);
                }
                catch
                {
                    // Skip a file that cannot be named.
                }
            }
        }
        catch
        {
            return null;
        }

        if (images.Count == 0)
            return null;
        images.Sort((a, b) => PathUtil.NaturalCompare(Path.GetFileName(a), Path.GetFileName(b)));
        return direction > 0 ? images[0] : images[^1];
    }

    private static string DeleteImage(string path)
    {
        string full;
        try
        {
            full = Path.GetFullPath(path);
        }
        catch
        {
            return Json(new { ok = false });
        }

        if (Directory.Exists(full))
        {
            if (PathUtil.IsRoot(full))
                return Json(new { ok = false });
            try
            {
                Microsoft.VisualBasic.FileIO.FileSystem.DeleteDirectory(
                    full,
                    Microsoft.VisualBasic.FileIO.UIOption.OnlyErrorDialogs,
                    Microsoft.VisualBasic.FileIO.RecycleOption.SendToRecycleBin);
                ImageTagStore.OnDirectoryDeleted(full);
                return Json(new { ok = true });
            }
            catch
            {
                return Json(new { ok = false });
            }
        }

        if (!File.Exists(full) || !PathUtil.IsBrowseMedia(full))
            return Json(new { ok = false });

        try
        {
            Microsoft.VisualBasic.FileIO.FileSystem.DeleteFile(
                full,
                Microsoft.VisualBasic.FileIO.UIOption.OnlyErrorDialogs,
                Microsoft.VisualBasic.FileIO.RecycleOption.SendToRecycleBin);
            ImageTagStore.OnFileDeleted(full);
            return Json(new { ok = true });
        }
        catch
        {
            return Json(new { ok = false });
        }
    }

    private static string ListDirectory(string path)
    {
        if (string.IsNullOrWhiteSpace(path))
            return Json(new { error = "missing", path = "" });

        string full;
        try
        {
            full = Path.GetFullPath(path);
        }
        catch
        {
            return Json(new { error = "missing", path });
        }

        var payload = new DirectoryPayload
        {
            Path = full,
            Name = PathUtil.DisplayName(full),
            IsRoot = PathUtil.IsRoot(full),
            Parent = PathUtil.Parent(full) ?? "",
            Crumbs = PathUtil.Crumbs(full).Select(crumb => new NamedPath(crumb.Name, crumb.Path)).ToList()
        };

        if (!Directory.Exists(full))
        {
            payload.Error = "missing";
            return Json(payload);
        }

        try
        {
            var insideAlbum = full.EndsWith(".photo-album", StringComparison.OrdinalIgnoreCase)
                || full.IndexOf(".photo-album" + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) >= 0;
            var folders = new List<NamedPath>();
            foreach (var directory in Directory.EnumerateDirectories(full))
            {
                try
                {
                    var dirName = Path.GetFileName(directory);
                    if (insideAlbum && dirName.EndsWith(".note", StringComparison.OrdinalIgnoreCase))
                        continue;
                    folders.Add(new NamedPath(dirName, directory));
                }
                catch
                {
                    // Skip entries that disappear while the folder is being read.
                }
            }

            var images = new List<NamedPath>();
            var audios = new List<NamedPath>();
            var videos = new List<NamedPath>();
            foreach (var file in Directory.EnumerateFiles(full))
            {
                try
                {
                    if (PathUtil.IsImage(file))
                        images.Add(new NamedPath(Path.GetFileName(file), file));
                    else if (!insideAlbum && PathUtil.IsAudio(file))
                        audios.Add(new NamedPath(Path.GetFileName(file), file));
                    else if (!insideAlbum && PathUtil.IsVideo(file))
                        videos.Add(new NamedPath(Path.GetFileName(file), file));
                }
                catch
                {
                    // Skip a file that cannot be named.
                }
            }

            folders.Sort((a, b) => PathUtil.NaturalCompare(a.Name, b.Name));
            images.Sort((a, b) => PathUtil.NaturalCompare(a.Name, b.Name));
            audios.Sort((a, b) => PathUtil.NaturalCompare(a.Name, b.Name));
            videos.Sort((a, b) => PathUtil.NaturalCompare(a.Name, b.Name));
            payload.Folders = folders;
            payload.Images = images;
            payload.Audios = audios;
            payload.Videos = videos;
            return Json(payload);
        }
        catch (UnauthorizedAccessException)
        {
            payload.Error = "denied";
            return Json(payload);
        }
        catch (Exception)
        {
            payload.Error = "denied";
            return Json(payload);
        }
    }

    private sealed class DirectoryPayload
    {
        public string? Error { get; set; }
        public string Path { get; set; } = "";
        public string Name { get; set; } = "";
        public bool IsRoot { get; set; }
        public string Parent { get; set; } = "";
        public List<NamedPath> Crumbs { get; set; } = [];
        public List<NamedPath> Folders { get; set; } = [];
        public List<NamedPath> Images { get; set; } = [];
        public List<NamedPath> Audios { get; set; } = [];
        public List<NamedPath> Videos { get; set; } = [];
    }

    private sealed class NamedPath
    {
        public NamedPath()
        {
        }

        public NamedPath(string name, string path)
        {
            Name = name;
            Path = path;
        }

        public string Name { get; set; } = "";
        public string Path { get; set; } = "";
    }
}
