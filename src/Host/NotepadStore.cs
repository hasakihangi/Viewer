using System.Diagnostics;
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
                                notes.Add(new TreeNoteItem
                                {
                                    Name = stem,
                                    Path = logicalPath,
                                    UpdatedAt = new DateTimeOffset(innerInfo.LastWriteTimeUtc).ToUnixTimeMilliseconds(),
                                    CreatedAt = TryReadCreateTimeMs(innerTxt)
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

                notes.Add(new TreeNoteItem
                {
                    Name = Path.GetFileNameWithoutExtension(info.Name),
                    Path = logicalPath,
                    UpdatedAt = new DateTimeOffset(info.LastWriteTimeUtc).ToUnixTimeMilliseconds(),
                    CreatedAt = TryReadCreateTimeMs(info.FullName)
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

    public static string CreateFolder(string? rootDir, string? parentDir, string? name)
    {
        if (!TryNormalizeRoot(rootDir, out var root))
            return Fail("no-root");

        var targetParent = string.IsNullOrWhiteSpace(parentDir) ? root : parentDir;
        if (!TryResolveInsideRoot(root, targetParent, out var fullParent) || !Directory.Exists(fullParent))
            return Fail("invalid-path");

        if (!TryCleanItemName(name, out var cleanName))
            return Fail("invalid-name");

        var dirPath = Path.GetFullPath(Path.Combine(fullParent, cleanName));
        lock (Gate)
        {
            try
            {
                if (Directory.Exists(dirPath))
                    return Fail("exists");

                Directory.CreateDirectory(dirPath);
                return JsonSerializer.Serialize(new
                {
                    ok = true,
                    path = dirPath,
                    name = cleanName
                }, Options);
            }
            catch (Exception ex)
            {
                return Fail(ex.Message);
            }
        }
    }

    public static string CreateAlbum(string? rootDir, string? parentDir, string? name)
    {
        if (!TryNormalizeRoot(rootDir, out var root))
            return Fail("no-root");

        var targetParent = string.IsNullOrWhiteSpace(parentDir) ? root : parentDir;
        if (!TryResolveInsideRoot(root, targetParent, out var fullParent) || !Directory.Exists(fullParent))
            return Fail("invalid-path");

        if (fullParent.EndsWith(AlbumSuffix, StringComparison.OrdinalIgnoreCase))
            return Fail("invalid-path");

        var rawName = (name ?? "").Trim();
        if (rawName.EndsWith(AlbumSuffix, StringComparison.OrdinalIgnoreCase))
            rawName = rawName[..^AlbumSuffix.Length].Trim();

        if (!TryCleanItemName(rawName, out var cleanName))
            return Fail("invalid-name");

        var dirPath = Path.GetFullPath(Path.Combine(fullParent, cleanName + AlbumSuffix));
        lock (Gate)
        {
            try
            {
                if (Directory.Exists(dirPath))
                    return Fail("exists");

                Directory.CreateDirectory(dirPath);
                return JsonSerializer.Serialize(new
                {
                    ok = true,
                    path = dirPath,
                    name = cleanName,
                    isAlbum = true
                }, Options);
            }
            catch (Exception ex)
            {
                return Fail(ex.Message);
            }
        }
    }

    public static string RenameItem(string? rootDir, string? targetPath, string? newName)
    {
        if (!TryNormalizeRoot(rootDir, out var root))
            return Fail("no-root");

        if (!TryResolveInsideRoot(root, targetPath, out var fullTarget) || string.Equals(fullTarget, root, StringComparison.OrdinalIgnoreCase))
            return Fail("invalid-path");

        if (!TryCleanItemName(newName, out var cleanName))
            return Fail("invalid-name");

        var parent = Path.GetDirectoryName(fullTarget);
        if (string.IsNullOrEmpty(parent))
            return Fail("invalid-path");

        lock (Gate)
        {
            try
            {
                if (fullTarget.EndsWith(".txt", StringComparison.OrdinalIgnoreCase) && NoteExists(fullTarget))
                {
                    var destFile = Path.GetFullPath(Path.Combine(parent, cleanName + ".txt"));
                    var caseOnly = string.Equals(fullTarget, destFile, StringComparison.OrdinalIgnoreCase);
                    if (caseOnly)
                    {
                        if (string.Equals(Path.GetFileNameWithoutExtension(fullTarget), cleanName, StringComparison.Ordinal))
                            return JsonSerializer.Serialize(new { ok = true, path = destFile, name = cleanName }, Options);
                    }
                    else if (NoteExists(destFile))
                    {
                        return Fail("exists");
                    }

                    var oldAssets = GetNoteAssetDir(fullTarget);
                    var newAssets = GetNoteAssetDir(destFile);
                    if (!caseOnly && Directory.Exists(oldAssets) && Directory.Exists(newAssets))
                        return Fail("assets-conflict");

                    if (File.Exists(fullTarget))
                    {
                        if (caseOnly)
                        {
                            var tempFile = fullTarget + ".renaming_" + Guid.NewGuid().ToString("N")[..6];
                            File.Move(fullTarget, tempFile);
                            File.Move(tempFile, destFile);
                        }
                        else
                        {
                            File.Move(fullTarget, destFile);
                        }
                    }

                    if (Directory.Exists(oldAssets))
                    {
                        if (caseOnly)
                        {
                            var tempDir = Path.Combine(parent, ".renaming_" + Guid.NewGuid().ToString("N")[..6] + ".note");
                            Directory.Move(oldAssets, tempDir);
                            Directory.Move(tempDir, newAssets);
                        }
                        else if (!string.Equals(oldAssets, newAssets, StringComparison.OrdinalIgnoreCase))
                        {
                            Directory.Move(oldAssets, newAssets);
                        }

                        var oldInner = Path.Combine(newAssets, Path.GetFileName(fullTarget));
                        var newInner = Path.Combine(newAssets, Path.GetFileName(destFile));
                        if (File.Exists(oldInner))
                        {
                            if (caseOnly)
                            {
                                var tempInner = oldInner + ".renaming_" + Guid.NewGuid().ToString("N")[..6];
                                File.Move(oldInner, tempInner);
                                File.Move(tempInner, newInner);
                            }
                            else if (!string.Equals(oldInner, newInner, StringComparison.OrdinalIgnoreCase))
                            {
                                File.Move(oldInner, newInner, overwrite: true);
                            }
                        }
                    }

                    SyncLinksOnPathChangedLocked(root, fullTarget, destFile, isFolder: false);

                    var resultJson = JsonSerializer.Serialize(new
                    {
                        ok = true,
                        oldPath = fullTarget,
                        path = destFile,
                        name = cleanName,
                        isFolder = false
                    }, Options);
                    NotifyTreeChanged();
                    return resultJson;
                }

                if (Directory.Exists(fullTarget))
                {
                    var isAlbum = fullTarget.EndsWith(AlbumSuffix, StringComparison.OrdinalIgnoreCase);
                    var targetClean = cleanName;
                    if (isAlbum && targetClean.EndsWith(AlbumSuffix, StringComparison.OrdinalIgnoreCase))
                        targetClean = targetClean[..^AlbumSuffix.Length].Trim();
                    if (string.IsNullOrEmpty(targetClean))
                        return Fail("invalid-name");

                    var destName = isAlbum ? targetClean + AlbumSuffix : targetClean;
                    var destDir = Path.GetFullPath(Path.Combine(parent, destName));
                    var caseOnly = string.Equals(fullTarget, destDir, StringComparison.OrdinalIgnoreCase);
                    if (!caseOnly && Directory.Exists(destDir))
                        return Fail("exists");

                    if (!string.Equals(fullTarget, destDir, StringComparison.Ordinal))
                    {
                        if (caseOnly)
                        {
                            var tempDir = Path.Combine(parent, ".renaming_" + Guid.NewGuid().ToString("N")[..6]);
                            Directory.Move(fullTarget, tempDir);
                            Directory.Move(tempDir, destDir);
                        }
                        else
                        {
                            Directory.Move(fullTarget, destDir);
                        }
                    }

                    SyncLinksOnPathChangedLocked(root, fullTarget, destDir, isFolder: true);

                    var resultJson = JsonSerializer.Serialize(new
                    {
                        ok = true,
                        oldPath = fullTarget,
                        path = destDir,
                        name = targetClean,
                        isFolder = true,
                        isAlbum
                    }, Options);
                    NotifyTreeChanged();
                    return resultJson;
                }

                return Fail("missing");
            }
            catch (Exception ex)
            {
                return Fail(ex.Message);
            }
        }
    }

    public static string MoveItem(string? rootDir, string? sourcePath, string? destFolderPath)
    {
        if (!TryNormalizeRoot(rootDir, out var root))
            return Fail("no-root");

        if (!TryResolveInsideRoot(root, sourcePath, out var fullSource) || string.Equals(fullSource, root, StringComparison.OrdinalIgnoreCase))
            return Fail("invalid-source");

        var targetFolder = string.IsNullOrWhiteSpace(destFolderPath) ? root : destFolderPath;
        if (!TryResolveInsideRoot(root, targetFolder, out var fullDestFolder) || !Directory.Exists(fullDestFolder))
            return Fail("invalid-dest");

        if (fullDestFolder.EndsWith(AlbumSuffix, StringComparison.OrdinalIgnoreCase))
            return Fail("invalid-dest");

        var currentParent = Path.GetDirectoryName(fullSource);
        if (!string.IsNullOrEmpty(currentParent) && string.Equals(Path.GetFullPath(currentParent), fullDestFolder, StringComparison.OrdinalIgnoreCase))
            return JsonSerializer.Serialize(new { ok = true, unchanged = true, path = fullSource }, Options);

        lock (Gate)
        {
            try
            {
                if (fullSource.EndsWith(".txt", StringComparison.OrdinalIgnoreCase) && NoteExists(fullSource))
                {
                    var fileName = Path.GetFileName(fullSource);
                    var destFile = Path.GetFullPath(Path.Combine(fullDestFolder, fileName));
                    if (NoteExists(destFile))
                        return Fail("exists");

                    var oldAssets = GetNoteAssetDir(fullSource);
                    var newAssets = GetNoteAssetDir(destFile);
                    if (Directory.Exists(oldAssets) && Directory.Exists(newAssets))
                        return Fail("assets-conflict");

                    if (File.Exists(fullSource))
                        File.Move(fullSource, destFile);
                    if (Directory.Exists(oldAssets))
                        Directory.Move(oldAssets, newAssets);

                    SyncLinksOnPathChangedLocked(root, fullSource, destFile, isFolder: false);
                    var moveNoteJson = JsonSerializer.Serialize(new
                    {
                        ok = true,
                        oldPath = fullSource,
                        path = destFile,
                        destFolder = fullDestFolder,
                        isFolder = false
                    }, Options);
                    NotifyTreeChanged();
                    return moveNoteJson;
                }

                if (Directory.Exists(fullSource))
                {
                    var sourcePrefix = fullSource.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
                    if (string.Equals(fullSource, fullDestFolder, StringComparison.OrdinalIgnoreCase) ||
                        fullDestFolder.StartsWith(sourcePrefix, StringComparison.OrdinalIgnoreCase))
                    {
                        return Fail("cannot-move-into-self");
                    }

                    var dirName = Path.GetFileName(fullSource);
                    var destDir = Path.GetFullPath(Path.Combine(fullDestFolder, dirName));
                    if (Directory.Exists(destDir))
                        return Fail("exists");

                    Directory.Move(fullSource, destDir);
                    SyncLinksOnPathChangedLocked(root, fullSource, destDir, isFolder: true);
                    var moveDirJson = JsonSerializer.Serialize(new
                    {
                        ok = true,
                        oldPath = fullSource,
                        path = destDir,
                        destFolder = fullDestFolder,
                        isFolder = true
                    }, Options);
                    NotifyTreeChanged();
                    return moveDirJson;
                }

                return Fail("missing");
            }
            catch (Exception ex)
            {
                return Fail(ex.Message);
            }
        }
    }

    public static string DeleteItem(string? rootDir, string? targetPath)
    {
        if (!TryNormalizeRoot(rootDir, out var root))
            return Fail("no-root");

        if (!TryResolveInsideRoot(root, targetPath, out var fullTarget) || string.Equals(fullTarget, root, StringComparison.OrdinalIgnoreCase))
            return Fail("invalid-path");

        lock (Gate)
        {
            try
            {
                if (fullTarget.EndsWith(".txt", StringComparison.OrdinalIgnoreCase) && NoteExists(fullTarget))
                {
                    if (File.Exists(fullTarget))
                        File.Delete(fullTarget);
                    var assetsDir = GetNoteAssetDir(fullTarget);
                    if (Directory.Exists(assetsDir))
                    {
                        try { Directory.Delete(assetsDir, recursive: true); } catch { }
                    }
                    SyncLinksOnDeleteLocked(root, fullTarget, isFolder: false);
                    var resultJson = JsonSerializer.Serialize(new { ok = true, path = fullTarget, isFolder = false }, Options);
                    NotifyTreeChanged();
                    return resultJson;
                }

                if (Directory.Exists(fullTarget))
                {
                    Directory.Delete(fullTarget, recursive: true);
                    SyncLinksOnDeleteLocked(root, fullTarget, isFolder: true);
                    var resultJson = JsonSerializer.Serialize(new { ok = true, path = fullTarget, isFolder = true }, Options);
                    NotifyTreeChanged();
                    return resultJson;
                }

                return Fail("missing");
            }
            catch (Exception ex)
            {
                return Fail(ex.Message);
            }
        }
    }

    public static string ClearNote(string? rootDir, string? notePath)
    {
        if (!TryResolveNotePath(rootDir, notePath, out _, out var fullNote))
            return Fail("invalid-path");

        lock (Gate)
        {
            try
            {
                if (!NoteExists(fullNote))
                    return Fail("missing-note");

                var existingPhysical = ResolvePhysicalPath(fullNote);
                var frontmatterLines = BuildFrontmatterForSave(existingPhysical, out _);
                var clearedContent = PrependFrontmatter(frontmatterLines, "");
                var temp = fullNote + ".tmp";
                File.WriteAllText(temp, clearedContent, Utf8NoBom);
                File.Move(temp, fullNote, overwrite: true);

                var assetsDir = GetNoteAssetDir(fullNote);
                if (Directory.Exists(assetsDir))
                {
                    try { Directory.Delete(assetsDir, recursive: true); } catch { }
                }

                NoteChanged?.Invoke(fullNote, "");
                return JsonSerializer.Serialize(new { ok = true }, Options);
            }
            catch (Exception ex)
            {
                return Fail(ex.Message);
            }
        }
    }

    public static string GetCopyPath(string? rootDir, string? targetPath)
    {
        if (!TryNormalizeRoot(rootDir, out var root))
            return Fail("no-root");

        if (!TryResolveInsideRoot(root, targetPath, out var fullTarget))
            return Fail("invalid-path");

        try
        {
            if (fullTarget.EndsWith(".txt", StringComparison.OrdinalIgnoreCase) && NoteExists(fullTarget))
            {
                var inner = GetInnerNotePath(fullTarget);
                var copyPath = File.Exists(inner) ? GetNoteAssetDir(fullTarget) : fullTarget;
                return JsonSerializer.Serialize(new { ok = true, path = copyPath }, Options);
            }

            if (Directory.Exists(fullTarget))
            {
                return JsonSerializer.Serialize(new { ok = true, path = fullTarget }, Options);
            }

            return Fail("missing");
        }
        catch (Exception ex)
        {
            return Fail(ex.Message);
        }
    }

    public static string OpenNoteFolder(string? rootDir, string? notePath)
    {
        if (!TryNormalizeRoot(rootDir, out var root))
            return Fail("no-root");

        try
        {
            if (TryResolveInsideRoot(root, notePath, out var fullTarget) && NoteExists(fullTarget))
            {
                var physical = ResolvePhysicalPath(fullTarget);
                Process.Start(new ProcessStartInfo
                {
                    FileName = "explorer.exe",
                    Arguments = "/select,\"" + physical.Replace("\"", "") + "\"",
                    UseShellExecute = true
                });
            }
            else if (TryResolveInsideRoot(root, notePath, out var fullDir) && Directory.Exists(fullDir))
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = "explorer.exe",
                    Arguments = "\"" + fullDir.Replace("\"", "") + "\"",
                    UseShellExecute = true
                });
            }
            else
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = "explorer.exe",
                    Arguments = "\"" + root.Replace("\"", "") + "\"",
                    UseShellExecute = true
                });
            }
            return JsonSerializer.Serialize(new { ok = true }, Options);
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
    }

    private sealed class SavePayload
    {
        public string? RootDir { get; set; }
        public string? NotePath { get; set; }
        public string? SourceWindowId { get; set; }
        public bool PlainText { get; set; }
        public List<NoteBlock>? Blocks { get; set; }
    }
}
