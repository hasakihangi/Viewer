using System.Diagnostics;
using System.IO;
using System.Text.Json;

namespace Viewer.Host;

internal static partial class NotepadStore
{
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

    public static string ResolveCopyPath(string? targetPath)
    {
        if (string.IsNullOrWhiteSpace(targetPath))
            return "";
        try
        {
            var fullTarget = Path.GetFullPath(targetPath);
            if (fullTarget.EndsWith(".txt", StringComparison.OrdinalIgnoreCase) && NoteExists(fullTarget))
            {
                var inner = GetInnerNotePath(fullTarget);
                return File.Exists(inner) ? GetNoteAssetDir(fullTarget) : fullTarget;
            }
            return fullTarget;
        }
        catch
        {
            return targetPath;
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
                return JsonSerializer.Serialize(new { ok = true, path = ResolveCopyPath(fullTarget) }, Options);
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

    public static string LoadScrollStateJson()
    {
        lock (Gate)
        {
            var path = AppPaths.NoteScrollStateFile;
            if (!File.Exists(path))
                return "{}";
            try
            {
                var raw = File.ReadAllText(path, Utf8NoBom);
                return string.IsNullOrWhiteSpace(raw) ? "{}" : raw;
            }
            catch
            {
                return "{}";
            }
        }
    }

    public static string SaveScrollStateJson(string? payloadJson)
    {
        lock (Gate)
        {
            try
            {
                var path = AppPaths.NoteScrollStateFile;
                var dir = Path.GetDirectoryName(path);
                if (!string.IsNullOrEmpty(dir))
                    Directory.CreateDirectory(dir);
                var content = string.IsNullOrWhiteSpace(payloadJson) ? "{}" : payloadJson;
                var temp = path + ".tmp";
                File.WriteAllText(temp, content, Utf8NoBom);
                File.Move(temp, path, overwrite: true);
                return JsonSerializer.Serialize(new { ok = true }, Options);
            }
            catch
            {
                return Fail("save-failed");
            }
        }
    }
}
