using System.IO;
using System.Text.Json;

namespace Viewer.Host;

internal static partial class NotepadStore
{
    public static string ListTreeNode(string? rootDir, string? folderPath)
    {
        if (!TryNormalizeRoot(rootDir, out var root))
            return Fail("no-root");

        string targetDir;
        if (string.IsNullOrWhiteSpace(folderPath))
        {
            targetDir = root;
        }
        else if (!TryResolveInsideRoot(root, folderPath, out targetDir))
        {
            return Fail("invalid-path");
        }

        if (!Directory.Exists(targetDir))
            return Fail("missing-dir");

        try
        {
            var folders = new List<TreeFolderItem>();
            var albums = new List<TreeAlbumItem>();
            var notes = new List<TreeNoteItem>();
            var seenNotePaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            foreach (var dir in Directory.EnumerateDirectories(targetDir))
            {
                var info = new DirectoryInfo(dir);
                if ((info.Attributes & (FileAttributes.Hidden | FileAttributes.System)) != 0)
                    continue;
                if (string.Equals(info.Name, NoteDataDirName, StringComparison.OrdinalIgnoreCase))
                    continue;
                if (info.Name.EndsWith(".note", StringComparison.OrdinalIgnoreCase))
                {
                    var stem = info.Name[..^5];
                    if (!string.IsNullOrEmpty(stem))
                    {
                        var innerTxt = Path.Combine(info.FullName, stem + ".txt");
                        if (File.Exists(innerTxt))
                        {
                            var logicalPath = Path.GetFullPath(Path.Combine(targetDir, stem + ".txt"));
                            if (seenNotePaths.Add(logicalPath))
                            {
                                var innerInfo = new FileInfo(innerTxt);
                                var (createdAt, noteTags) = TryReadFrontmatterMeta(innerTxt);
                                notes.Add(new TreeNoteItem
                                {
                                    Name = stem,
                                    Path = logicalPath,
                                    UpdatedAt = new DateTimeOffset(innerInfo.LastWriteTimeUtc).ToUnixTimeMilliseconds(),
                                    CreatedAt = createdAt,
                                    Tags = noteTags
                                });
                            }
                        }
                    }
                    continue;
                }
                if (info.Name.EndsWith(AlbumSuffix, StringComparison.OrdinalIgnoreCase))
                {
                    var albumName = info.Name[..^AlbumSuffix.Length];
                    if (!string.IsNullOrEmpty(albumName))
                    {
                        albums.Add(new TreeAlbumItem
                        {
                            Name = albumName,
                            Path = Path.GetFullPath(info.FullName)
                        });
                    }
                    continue;
                }

                folders.Add(new TreeFolderItem
                {
                    Name = info.Name,
                    Path = Path.GetFullPath(info.FullName),
                    HasChildren = HasVisibleChildren(info.FullName)
                });
            }

            folders.Sort((a, b) => PathUtil.NaturalCompare(a.Name, b.Name));
            albums.Sort((a, b) => PathUtil.NaturalCompare(a.Name, b.Name));

            foreach (var file in Directory.EnumerateFiles(targetDir, "*.txt"))
            {
                var info = new FileInfo(file);
                if ((info.Attributes & (FileAttributes.Hidden | FileAttributes.System)) != 0)
                    continue;
                if (string.Equals(info.Name, NoteDataDirName, StringComparison.OrdinalIgnoreCase))
                    continue;

                var logicalPath = Path.GetFullPath(info.FullName);
                if (!seenNotePaths.Add(logicalPath))
                    continue;

                var (createdAt, noteTags) = TryReadFrontmatterMeta(info.FullName);
                notes.Add(new TreeNoteItem
                {
                    Name = Path.GetFileNameWithoutExtension(info.Name),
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

            return JsonSerializer.Serialize(new
            {
                ok = true,
                rootDir = root,
                folderPath = Path.GetFullPath(targetDir),
                folders,
                albums,
                notes
            }, Options);
        }
        catch (Exception ex)
        {
            return Fail(ex.Message);
        }
    }

    public static string ListAllNotes(string? rootDir)
    {
        if (!TryNormalizeRoot(rootDir, out var root))
            return Fail("no-root");

        try
        {
            var results = new List<object>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            void Walk(string dir, string relDir)
            {
                IEnumerable<string> subDirs;
                try { subDirs = Directory.EnumerateDirectories(dir); }
                catch { return; }

                foreach (var sub in subDirs)
                {
                    DirectoryInfo info;
                    try { info = new DirectoryInfo(sub); }
                    catch { continue; }
                    if ((info.Attributes & (FileAttributes.Hidden | FileAttributes.System | FileAttributes.ReparsePoint)) != 0)
                        continue;
                    if (string.Equals(info.Name, NoteDataDirName, StringComparison.OrdinalIgnoreCase))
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
                                if (seen.Add(logicalPath))
                                {
                                    results.Add(new
                                    {
                                        name = stem,
                                        path = logicalPath,
                                        folder = relDir,
                                        updatedAt = new DateTimeOffset(File.GetLastWriteTimeUtc(innerTxt)).ToUnixTimeMilliseconds()
                                    });
                                }
                            }
                        }
                        continue;
                    }

                    if (info.Name.EndsWith(AlbumSuffix, StringComparison.OrdinalIgnoreCase))
                        continue;

                    var nextRel = string.IsNullOrEmpty(relDir) ? info.Name : relDir + "/" + info.Name;
                    Walk(info.FullName, nextRel);
                }

                IEnumerable<string> files;
                try { files = Directory.EnumerateFiles(dir, "*.txt"); }
                catch { return; }

                foreach (var file in files)
                {
                    FileInfo info;
                    try { info = new FileInfo(file); }
                    catch { continue; }
                    if ((info.Attributes & (FileAttributes.Hidden | FileAttributes.System)) != 0)
                        continue;

                    var logicalPath = Path.GetFullPath(info.FullName);
                    if (!seen.Add(logicalPath))
                        continue;

                    results.Add(new
                    {
                        name = Path.GetFileNameWithoutExtension(info.Name),
                        path = logicalPath,
                        folder = relDir,
                        updatedAt = new DateTimeOffset(info.LastWriteTimeUtc).ToUnixTimeMilliseconds()
                    });
                }
            }

            Walk(root, "");
            return JsonSerializer.Serialize(new { ok = true, rootDir = root, notes = results }, Options);
        }
        catch (Exception ex)
        {
            return Fail(ex.Message);
        }
    }

    public static string ListAllFolders(string? rootDir)
    {
        if (!TryNormalizeRoot(rootDir, out var root))
            return Fail("no-root");

        try
        {
            var results = new List<object>
            {
                new
                {
                    name = PathUtil.DisplayName(root),
                    path = root,
                    relPath = "",
                    depth = 0
                }
            };

            void Walk(string dir, string relDir, int depth)
            {
                var subInfos = new List<DirectoryInfo>();
                try
                {
                    foreach (var sub in Directory.EnumerateDirectories(dir))
                    {
                        DirectoryInfo info;
                        try { info = new DirectoryInfo(sub); }
                        catch { continue; }
                        if ((info.Attributes & (FileAttributes.Hidden | FileAttributes.System | FileAttributes.ReparsePoint)) != 0)
                            continue;
                        if (string.Equals(info.Name, NoteDataDirName, StringComparison.OrdinalIgnoreCase))
                            continue;
                        if (info.Name.EndsWith(".note", StringComparison.OrdinalIgnoreCase))
                            continue;
                        if (info.Name.EndsWith(AlbumSuffix, StringComparison.OrdinalIgnoreCase))
                            continue;
                        subInfos.Add(info);
                    }
                }
                catch
                {
                    return;
                }

                subInfos.Sort((a, b) => PathUtil.NaturalCompare(a.Name, b.Name));
                foreach (var info in subInfos)
                {
                    var nextRel = string.IsNullOrEmpty(relDir) ? info.Name : relDir + "/" + info.Name;
                    var full = Path.GetFullPath(info.FullName);
                    results.Add(new
                    {
                        name = info.Name,
                        path = full,
                        relPath = nextRel,
                        depth
                    });
                    Walk(full, nextRel, depth + 1);
                }
            }

            Walk(root, "", 1);
            return JsonSerializer.Serialize(new { ok = true, rootDir = root, folders = results }, Options);
        }
        catch (Exception ex)
        {
            return Fail(ex.Message);
        }
    }

    private static bool HasVisibleChildren(string dirPath)
    {
        try
        {
            foreach (var sub in Directory.EnumerateDirectories(dirPath))
            {
                var info = new DirectoryInfo(sub);
                if ((info.Attributes & (FileAttributes.Hidden | FileAttributes.System)) != 0)
                    continue;
                if (string.Equals(info.Name, NoteDataDirName, StringComparison.OrdinalIgnoreCase))
                    continue;
                if (info.Name.EndsWith(".note", StringComparison.OrdinalIgnoreCase))
                {
                    var stem = info.Name[..^5];
                    if (!string.IsNullOrEmpty(stem) && File.Exists(Path.Combine(info.FullName, stem + ".txt")))
                        return true;
                    continue;
                }
                return true;
            }
            foreach (var file in Directory.EnumerateFiles(dirPath, "*.txt"))
            {
                var info = new FileInfo(file);
                if ((info.Attributes & (FileAttributes.Hidden | FileAttributes.System)) != 0)
                    continue;
                if (string.Equals(info.Name, NoteDataDirName, StringComparison.OrdinalIgnoreCase))
                    continue;
                return true;
            }
        }
        catch
        {
            // Ignore inaccessible directories.
        }
        return false;
    }

    private sealed class TreeFolderItem
    {
        public string Name { get; set; } = "";
        public string Path { get; set; } = "";
        public bool HasChildren { get; set; }
    }

    private sealed class TreeAlbumItem
    {
        public string Name { get; set; } = "";
        public string Path { get; set; } = "";
    }

    private sealed class TreeNoteItem
    {
        public string Name { get; set; } = "";
        public string Path { get; set; } = "";
        public long UpdatedAt { get; set; }
        public long? CreatedAt { get; set; }
        public List<string> Tags { get; set; } = [];
    }
}
