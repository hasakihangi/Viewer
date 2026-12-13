using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Media.Imaging;

namespace Viwer.Host;

internal static class NotepadStore
{
    private static readonly object Gate = new();
    private static readonly UTF8Encoding Utf8NoBom = new(encoderShouldEmitUTF8Identifier: false);
    private static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.Never
    };

    private static readonly Regex HeadingLineRegex = new(@"^(>{1,6})\s(.*)$", RegexOptions.Compiled);
    private static readonly Regex CloseLineRegex = new(@"^(<{1,6})\s*$", RegexOptions.Compiled);
    private static readonly Regex ImageLineRegex = new(@"^@img\s+(.+)$", RegexOptions.Compiled);
    private static readonly Regex NeedsEscapeRegex = new(@"^\\*(>{1,6}\s|<{1,6}\s*$|@img\s)", RegexOptions.Compiled);
    private static readonly Regex EscapedLineRegex = new(@"^\\(\\*)(>{1,6}\s|<{1,6}\s*$|@img\s)", RegexOptions.Compiled);

    public static event Action<string, string>? NoteChanged;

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
            foreach (var dir in Directory.EnumerateDirectories(targetDir))
            {
                var info = new DirectoryInfo(dir);
                if ((info.Attributes & (FileAttributes.Hidden | FileAttributes.System)) != 0)
                    continue;
                if (info.Name.EndsWith(".note", StringComparison.OrdinalIgnoreCase))
                    continue;

                folders.Add(new TreeFolderItem
                {
                    Name = info.Name,
                    Path = Path.GetFullPath(info.FullName),
                    HasChildren = HasVisibleChildren(info.FullName)
                });
            }

            folders.Sort((a, b) => PathUtil.NaturalCompare(a.Name, b.Name));

            var notes = new List<TreeNoteItem>();
            foreach (var file in Directory.EnumerateFiles(targetDir, "*.txt"))
            {
                var info = new FileInfo(file);
                if ((info.Attributes & (FileAttributes.Hidden | FileAttributes.System)) != 0)
                    continue;

                notes.Add(new TreeNoteItem
                {
                    Name = Path.GetFileNameWithoutExtension(info.Name),
                    Path = Path.GetFullPath(info.FullName),
                    UpdatedAt = new DateTimeOffset(info.LastWriteTimeUtc).ToUnixTimeMilliseconds()
                });
            }

            notes.Sort((a, b) => PathUtil.NaturalCompare(a.Name, b.Name));

            return JsonSerializer.Serialize(new
            {
                ok = true,
                rootDir = root,
                folderPath = Path.GetFullPath(targetDir),
                folders,
                notes
            }, Options);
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
                if (!File.Exists(fullNote))
                    return Fail("missing-note");

                var blocks = Parse(fullNote, File.ReadAllText(fullNote, Utf8NoBom));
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
                var content = Serialize(blocks);
                var temp = fullNote + ".tmp";
                File.WriteAllText(temp, content, Utf8NoBom);
                File.Move(temp, fullNote, overwrite: true);

                CleanupUnusedAssets(fullNote, blocks);

                var sourceWindowId = payload.SourceWindowId ?? "";
                NoteChanged?.Invoke(fullNote, sourceWindowId);

                return JsonSerializer.Serialize(new
                {
                    ok = true,
                    notePath = fullNote,
                    updatedAt = DateTimeOffset.Now.ToUnixTimeMilliseconds()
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

        if (!TryCleanItemName(name, out var cleanName))
            return Fail("invalid-name");

        var filePath = Path.GetFullPath(Path.Combine(fullParent, cleanName + ".txt"));
        lock (Gate)
        {
            try
            {
                if (File.Exists(filePath))
                    return Fail("exists");

                File.WriteAllText(filePath, "", Utf8NoBom);
                return JsonSerializer.Serialize(new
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
                if (File.Exists(fullTarget))
                {
                    if (!fullTarget.EndsWith(".txt", StringComparison.OrdinalIgnoreCase))
                        return Fail("invalid-path");

                    var destFile = Path.GetFullPath(Path.Combine(parent, cleanName + ".txt"));
                    if (string.Equals(fullTarget, destFile, StringComparison.OrdinalIgnoreCase))
                    {
                        if (string.Equals(Path.GetFileNameWithoutExtension(fullTarget), cleanName, StringComparison.Ordinal))
                            return JsonSerializer.Serialize(new { ok = true, path = destFile, name = cleanName }, Options);
                    }
                    else if (File.Exists(destFile))
                    {
                        return Fail("exists");
                    }

                    var oldAssets = GetNoteAssetDir(fullTarget);
                    var newAssets = GetNoteAssetDir(destFile);
                    if (Directory.Exists(oldAssets) && !string.Equals(oldAssets, newAssets, StringComparison.OrdinalIgnoreCase) && Directory.Exists(newAssets))
                        return Fail("assets-conflict");

                    File.Move(fullTarget, destFile);
                    if (Directory.Exists(oldAssets) && !string.Equals(oldAssets, newAssets, StringComparison.OrdinalIgnoreCase))
                        Directory.Move(oldAssets, newAssets);

                    return JsonSerializer.Serialize(new
                    {
                        ok = true,
                        oldPath = fullTarget,
                        path = destFile,
                        name = cleanName,
                        isFolder = false
                    }, Options);
                }

                if (Directory.Exists(fullTarget))
                {
                    var destDir = Path.GetFullPath(Path.Combine(parent, cleanName));
                    if (!string.Equals(fullTarget, destDir, StringComparison.OrdinalIgnoreCase) && Directory.Exists(destDir))
                        return Fail("exists");

                    if (!string.Equals(fullTarget, destDir, StringComparison.Ordinal))
                        Directory.Move(fullTarget, destDir);

                    return JsonSerializer.Serialize(new
                    {
                        ok = true,
                        oldPath = fullTarget,
                        path = destDir,
                        name = cleanName,
                        isFolder = true
                    }, Options);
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
                if (File.Exists(fullTarget))
                {
                    File.Delete(fullTarget);
                    var assetsDir = GetNoteAssetDir(fullTarget);
                    if (Directory.Exists(assetsDir))
                    {
                        try { Directory.Delete(assetsDir, recursive: true); } catch { }
                    }
                    return JsonSerializer.Serialize(new { ok = true, path = fullTarget, isFolder = false }, Options);
                }

                if (Directory.Exists(fullTarget))
                {
                    Directory.Delete(fullTarget, recursive: true);
                    return JsonSerializer.Serialize(new { ok = true, path = fullTarget, isFolder = true }, Options);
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
                if (!File.Exists(fullNote))
                    return Fail("missing-note");

                var temp = fullNote + ".tmp";
                File.WriteAllText(temp, "", Utf8NoBom);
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

    public static string OpenNoteFolder(string? rootDir, string? notePath)
    {
        if (!TryNormalizeRoot(rootDir, out var root))
            return Fail("no-root");

        try
        {
            if (TryResolveInsideRoot(root, notePath, out var fullTarget) && File.Exists(fullTarget))
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = "explorer.exe",
                    Arguments = "/select,\"" + fullTarget.Replace("\"", "") + "\"",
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

    public static Task<string> PasteImage(string? rootDir, string? notePath)
    {
        if (!TryResolveNotePath(rootDir, notePath, out _, out var fullNote))
            return Task.FromResult(Fail("invalid-path"));

        return OnUi(() => PasteImageCore(fullNote));
    }

    public static string SaveImageData(string? rootDir, string? notePath, string? base64)
    {
        if (!TryResolveNotePath(rootDir, notePath, out _, out var fullNote))
            return Fail("invalid-path");

        if (string.IsNullOrWhiteSpace(base64))
            return Fail("empty");

        try
        {
            var comma = base64.IndexOf(',');
            var raw = comma >= 0 ? base64[(comma + 1)..] : base64;
            var bytes = Convert.FromBase64String(raw);
            using var ms = new MemoryStream(bytes);
            var frame = BitmapFrame.Create(ms, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
            frame.Freeze();
            return SaveBitmapToNoteAssets(fullNote, frame);
        }
        catch (Exception ex)
        {
            return Fail(ex.Message);
        }
    }

    public static Task<string> CopyImage(string? rootDir, string? notePath, string? fileOrPath)
    {
        if (!TryResolveNotePath(rootDir, notePath, out _, out var fullNote))
            return Task.FromResult(Fail("invalid-path"));

        return CopyImageAsync(fullNote, fileOrPath);
    }

    public static async Task<string> CopyMixed(string json)
    {
        MixedCopyPayload? payload;
        try
        {
            payload = JsonSerializer.Deserialize<MixedCopyPayload>(json ?? "", Options);
        }
        catch
        {
            return Fail("invalid-json");
        }

        if (payload == null)
            return Fail("invalid-json");

        var text = payload.Text ?? "";
        var resolvedImages = new List<string>();
        if (payload.Images != null && TryResolveNotePath(payload.RootDir, payload.NotePath, out _, out var fullNote))
        {
            foreach (var item in payload.Images)
            {
                if (TryResolveAssetPath(fullNote, item, out var full) && File.Exists(full))
                    resolvedImages.Add(full);
            }
        }

        if (resolvedImages.Count == 0 && text.Length == 0)
            return Fail("empty");

        // Pure text copy.
        if (resolvedImages.Count == 0)
        {
            var okText = await TrySetTextAsync(text);
            return okText
                ? JsonSerializer.Serialize(new { ok = true, imageCount = 0, hasText = true }, Options)
                : Fail("clipboard-busy");
        }

        // Single image only.
        if (resolvedImages.Count == 1 && text.Length == 0)
        {
            var preloaded = await Task.Run(() => PreloadImagePayload(resolvedImages[0]));
            if (preloaded == null)
                return Fail("missing");

            var okImg = await TrySetPreloadedImageAsync(preloaded);
            return okImg
                ? JsonSerializer.Serialize(new { ok = true, imageCount = 1, hasText = false }, Options)
                : Fail("clipboard-busy");
        }

        // Pre-load all raw PNG bytes + frozen BitmapSources off the UI thread so clipboard writes never stall UI.
        var preloadedList = await Task.Run(() =>
        {
            var list = new List<PreloadedImage?>(resolvedImages.Count);
            foreach (var path in resolvedImages)
                list.Add(PreloadImagePayload(path));
            return list;
        });

        // Reverse order (picture-N -> ... -> picture-1), then text last, so Win+V shows: text, picture-1, picture-2...
        var copiedImages = 0;
        for (var i = preloadedList.Count - 1; i >= 0; i--)
        {
            var preloaded = preloadedList[i];
            if (preloaded != null)
            {
                var ok = await TrySetPreloadedImageAsync(preloaded);
                if (ok)
                    copiedImages++;
            }

            if (i > 0 || text.Length > 0)
                await Task.Delay(180);
        }

        var hasText = text.Length > 0;
        if (hasText)
        {
            var okText = await TrySetTextAsync(text);
            if (!okText && copiedImages == 0)
                return Fail("clipboard-busy");
        }

        return JsonSerializer.Serialize(new { ok = true, imageCount = copiedImages, hasText }, Options);
    }

    private static string PasteImageCore(string fullNote)
    {
        try
        {
            if (Clipboard.ContainsData("PNG") && Clipboard.GetData("PNG") is MemoryStream png)
            {
                var frame = BitmapFrame.Create(png, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
                frame.Freeze();
                return SaveBitmapToNoteAssets(fullNote, frame);
            }

            if (Clipboard.ContainsImage())
            {
                var bitmap = Clipboard.GetImage();
                if (bitmap != null)
                {
                    if (bitmap.CanFreeze)
                        bitmap.Freeze();
                    return SaveBitmapToNoteAssets(fullNote, bitmap);
                }
            }

            if (Clipboard.ContainsFileDropList())
            {
                var files = Clipboard.GetFileDropList();
                if (files != null)
                {
                    foreach (string? file in files)
                    {
                        if (!string.IsNullOrWhiteSpace(file) && File.Exists(file) && PathUtil.IsImage(file))
                        {
                            if (TryLoadBitmap(file, out var bitmap))
                                return SaveBitmapToNoteAssets(fullNote, bitmap);
                        }
                    }
                }
            }
        }
        catch (Exception ex)
        {
            return Fail(ex.Message);
        }

        return Fail("no-image");
    }

    private static string SaveBitmapToNoteAssets(string fullNote, BitmapSource bitmap)
    {
        lock (Gate)
        {
            var assetsDir = GetNoteAssetDir(fullNote);
            Directory.CreateDirectory(assetsDir);
            var fileName = $"img_{DateTime.Now:yyyyMMdd_HHmmss}_{Guid.NewGuid().ToString("N")[..6]}.png";
            var fullPath = Path.Combine(assetsDir, fileName);

            var encoder = new PngBitmapEncoder();
            encoder.Frames.Add(BitmapFrame.Create(bitmap));
            using (var stream = File.Create(fullPath))
                encoder.Save(stream);

            return JsonSerializer.Serialize(new
            {
                ok = true,
                file = fileName,
                path = fullPath
            }, Options);
        }
    }

    private static async Task<string> CopyImageAsync(string fullNote, string? fileOrPath)
    {
        if (!TryResolveAssetPath(fullNote, fileOrPath, out var full) || !File.Exists(full))
            return Fail("missing");

        var preloaded = await Task.Run(() => PreloadImagePayload(full));
        if (preloaded == null)
            return Fail("missing");

        return await TrySetPreloadedImageAsync(preloaded)
            ? JsonSerializer.Serialize(new { ok = true }, Options)
            : Fail("clipboard-busy");
    }

    private static PreloadedImage? PreloadImagePayload(string fullPath)
    {
        try
        {
            var bytes = File.ReadAllBytes(fullPath);
            using var ms = new MemoryStream(bytes, writable: false);
            var image = new BitmapImage();
            image.BeginInit();
            image.CacheOption = BitmapCacheOption.OnLoad;
            image.StreamSource = ms;
            image.EndInit();
            image.Freeze();

            var isPng = bytes.Length >= 8
                && bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47;
            if (!isPng)
            {
                using var pngOut = new MemoryStream();
                var encoder = new PngBitmapEncoder();
                encoder.Frames.Add(BitmapFrame.Create(image));
                encoder.Save(pngOut);
                bytes = pngOut.ToArray();
            }

            return new PreloadedImage(image, bytes);
        }
        catch
        {
            return null;
        }
    }

    private static Task<bool> TrySetPreloadedImageAsync(PreloadedImage preloaded)
    {
        return TrySetClipboardAsync(() =>
        {
            var data = new DataObject();
            data.SetImage(preloaded.Bitmap);
            data.SetData("PNG", new MemoryStream(preloaded.PngBytes, writable: false), false);
            return data;
        });
    }

    private static Task<bool> TrySetTextAsync(string text)
    {
        return TrySetClipboardAsync(() =>
        {
            var data = new DataObject();
            data.SetText(text, TextDataFormat.UnicodeText);
            return data;
        });
    }

    private static async Task<bool> TrySetClipboardAsync(Func<DataObject> createData)
    {
        for (var attempt = 0; attempt < 10; attempt++)
        {
            var done = await OnUiBool(() =>
            {
                try
                {
                    Clipboard.SetDataObject(createData(), true);
                    return true;
                }
                catch (ExternalException)
                {
                    return false;
                }
                catch
                {
                    return false;
                }
            });

            if (done)
                return true;

            await Task.Delay(50);
        }

        return false;
    }

    private static bool TryLoadBitmap(string path, out BitmapSource bitmap)
    {
        try
        {
            var image = new BitmapImage();
            image.BeginInit();
            image.CacheOption = BitmapCacheOption.OnLoad;
            image.UriSource = new Uri(path);
            image.EndInit();
            image.Freeze();
            bitmap = image;
            return true;
        }
        catch
        {
            bitmap = null!;
            return false;
        }
    }

    private static List<NoteBlock> Parse(string fullNote, string raw)
    {
        var blocks = new List<NoteBlock>();
        if (string.IsNullOrEmpty(raw))
            return blocks;

        var normalized = raw.Replace("\r\n", "\n").Replace('\r', '\n');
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
                    blocks.Add(new NoteBlock
                    {
                        Type = "image",
                        File = NormalizeFileName(rel),
                        Path = full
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
                    referenced.Add(full);
            }

            var remaining = 0;
            foreach (var file in Directory.EnumerateFiles(assetsDir))
            {
                var full = Path.GetFullPath(file);
                if (!referenced.Contains(full))
                {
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

    private static bool HasVisibleChildren(string dirPath)
    {
        try
        {
            foreach (var sub in Directory.EnumerateDirectories(dirPath))
            {
                var info = new DirectoryInfo(sub);
                if ((info.Attributes & (FileAttributes.Hidden | FileAttributes.System)) != 0)
                    continue;
                if (info.Name.EndsWith(".note", StringComparison.OrdinalIgnoreCase))
                    continue;
                return true;
            }
            foreach (var file in Directory.EnumerateFiles(dirPath, "*.txt"))
            {
                var info = new FileInfo(file);
                if ((info.Attributes & (FileAttributes.Hidden | FileAttributes.System)) != 0)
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
        if (cleanName.EndsWith(".note", StringComparison.OrdinalIgnoreCase))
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

    private sealed record PreloadedImage(BitmapSource Bitmap, byte[] PngBytes);

    private sealed class TreeFolderItem
    {
        public string Name { get; set; } = "";
        public string Path { get; set; } = "";
        public bool HasChildren { get; set; }
    }

    private sealed class TreeNoteItem
    {
        public string Name { get; set; } = "";
        public string Path { get; set; } = "";
        public long UpdatedAt { get; set; }
    }

    private sealed class SavePayload
    {
        public string? RootDir { get; set; }
        public string? NotePath { get; set; }
        public string? SourceWindowId { get; set; }
        public List<NoteBlock>? Blocks { get; set; }
    }

    private sealed class MixedCopyPayload
    {
        public string? RootDir { get; set; }
        public string? NotePath { get; set; }
        public string? Text { get; set; }
        public List<string>? Images { get; set; }
    }

    private sealed class NoteBlock
    {
        public string Type { get; set; } = "text";
        public int Level { get; set; }
        public string Text { get; set; } = "";
        public string File { get; set; } = "";
        public string Path { get; set; } = "";
    }
}
