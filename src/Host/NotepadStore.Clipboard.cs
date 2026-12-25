using System.Buffers.Binary;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using WinRtClipboard = Windows.ApplicationModel.DataTransfer.Clipboard;

namespace Viewer.Host;

internal static partial class NotepadStore
{
    private static InternalClipboardEntry? _internalClipboard;

    private const uint CfUnicodeText = 13;
    private const uint CfDib = 8;
    private const uint GmemMoveable = 0x0002;
    private static readonly uint CfPng = RegisterClipboardFormat("PNG");
    private static readonly SemaphoreSlim ClipboardGate = new(1, 1);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool OpenClipboard(IntPtr hWndNewOwner);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool CloseClipboard();

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool EmptyClipboard();

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetClipboardData(uint uFormat, IntPtr hMem);

    [DllImport("user32.dll")]
    private static extern uint GetClipboardSequenceNumber();

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint RegisterClipboardFormat(string lpszFormat);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GlobalAlloc(uint uFlags, UIntPtr dwBytes);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GlobalLock(IntPtr hMem);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GlobalUnlock(IntPtr hMem);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GlobalFree(IntPtr hMem);

    public static Task<string> PasteImage(string? rootDir, string? notePath)
    {
        if (!TryResolveNotePath(rootDir, notePath, out _, out var fullNote))
            return Task.FromResult(Fail("invalid-path"));

        return OnUi(() => PasteImageCore(fullNote));
    }

    public static async Task<string> CreateNoteFromClipboardAsync(string? rootDir, string? parentDir)
    {
        if (!TryNormalizeRoot(rootDir, out var root))
            return Fail("no-root");

        var targetParent = string.IsNullOrWhiteSpace(parentDir) ? root : parentDir;
        if (!TryResolveInsideRoot(root, targetParent, out var fullParent) || !Directory.Exists(fullParent))
            return Fail("invalid-path");

        if (fullParent.EndsWith(AlbumSuffix, StringComparison.OrdinalIgnoreCase))
            return Fail("invalid-path");

        InternalClipboardEntry? internalEntry = null;
        var currentSeq = GetClipboardSequenceNumber();
        lock (Gate)
        {
            var entry = _internalClipboard;
            if (entry != null && (entry.IsWritingSystemClipboard || entry.ClipboardSeq == currentSeq))
            {
                if (entry.Blocks.Any(b => b.Type == "image"))
                    internalEntry = entry;
            }
        }

        if (internalEntry != null)
        {
            return await Task.Run(() => CreateNoteFromInternalClipboard(fullParent, internalEntry));
        }

        var snapshot = await ReadSystemClipboardSnapshotAsync();
        if (!string.IsNullOrEmpty(snapshot.Text))
        {
            return await Task.Run(() => CreateNoteFromPlainText(fullParent, snapshot.Text));
        }

        if (snapshot.Image != null)
        {
            return await Task.Run(() => CreateNoteFromBitmap(fullParent, snapshot.Image));
        }

        return Fail("empty");
    }

    private sealed record SystemClipboardSnapshot(string? Text, BitmapSource? Image);

    private static Task<SystemClipboardSnapshot> ReadSystemClipboardSnapshotAsync()
    {
        var dispatcher = Application.Current?.Dispatcher;
        if (dispatcher == null)
            return Task.FromResult(new SystemClipboardSnapshot(null, null));

        if (dispatcher.CheckAccess())
            return Task.FromResult(ReadSystemClipboardSnapshotCore());

        return dispatcher.InvokeAsync(ReadSystemClipboardSnapshotCore).Task;
    }

    private static SystemClipboardSnapshot ReadSystemClipboardSnapshotCore()
    {
        try
        {
            if (Clipboard.ContainsText())
            {
                var text = Clipboard.GetText();
                if (!string.IsNullOrEmpty(text))
                    return new SystemClipboardSnapshot(text, null);
            }

            if (Clipboard.ContainsData("PNG") && Clipboard.GetData("PNG") is MemoryStream png)
            {
                var frame = BitmapFrame.Create(png, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
                frame.Freeze();
                return new SystemClipboardSnapshot(null, frame);
            }

            if (Clipboard.ContainsImage())
            {
                var bitmap = Clipboard.GetImage();
                if (bitmap != null)
                {
                    if (bitmap.CanFreeze)
                        bitmap.Freeze();
                    return new SystemClipboardSnapshot(null, bitmap);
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
                                return new SystemClipboardSnapshot(null, bitmap);
                        }
                    }
                }
            }
        }
        catch
        {
            // Ignore clipboard read failure.
        }

        return new SystemClipboardSnapshot(null, null);
    }

    private static (string CleanName, string FilePath) AllocateTimestampNotePath(string fullParent, DateTime now)
    {
        var baseName = now.ToString("yyyy-MM-dd HH-mm", CultureInfo.InvariantCulture);
        var candidate = baseName;
        var index = 2;
        while (NoteExists(Path.GetFullPath(Path.Combine(fullParent, candidate + ".txt"))))
        {
            candidate = $"{baseName} {index}";
            index++;
        }

        return (candidate, Path.GetFullPath(Path.Combine(fullParent, candidate + ".txt")));
    }

    private static readonly Regex MarkdownHeadingLineRegex = new(@"^(#{1,6})[ \t]+(.*)$", RegexOptions.Compiled);
    private static readonly Regex MarkdownHeadingClosingHashesRegex = new(@"[ \t]+#+[ \t]*$", RegexOptions.Compiled);
    private static readonly Regex FenceOpenRegex = new(@"^[\t ]*(`{3,}|~{3,})", RegexOptions.Compiled);

    private static List<NoteBlock> ParseClipboardPlainTextToBlocks(string text)
    {
        var blocks = new List<NoteBlock>();
        var textLines = new List<string>();
        var normalized = (text ?? "").Replace("\r\n", "\n").Replace('\r', '\n');
        var lines = normalized.Split('\n');

        char fenceChar = '\0';
        int fenceLen = 0;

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
            if (fenceChar != '\0')
            {
                textLines.Add(line);
                var trimmed = line.TrimStart('\t', ' ');
                if (trimmed.Length >= fenceLen && trimmed[0] == fenceChar)
                {
                    var count = 0;
                    while (count < trimmed.Length && trimmed[count] == fenceChar)
                        count++;
                    if (count >= fenceLen && trimmed[count..].Trim().Length == 0)
                    {
                        fenceChar = '\0';
                        fenceLen = 0;
                    }
                }
                continue;
            }

            var fenceMatch = FenceOpenRegex.Match(line);
            if (fenceMatch.Success)
            {
                var marker = fenceMatch.Groups[1].Value;
                if (marker[0] != '`' || !line[(fenceMatch.Index + fenceMatch.Length)..].Contains('`'))
                {
                    fenceChar = marker[0];
                    fenceLen = marker.Length;
                    textLines.Add(line);
                    continue;
                }
            }

            var headingMatch = MarkdownHeadingLineRegex.Match(line);
            if (headingMatch.Success)
            {
                FlushText();
                var level = headingMatch.Groups[1].Value.Length;
                var title = MarkdownHeadingClosingHashesRegex.Replace(headingMatch.Groups[2].Value, "");
                blocks.Add(new NoteBlock
                {
                    Type = "heading",
                    Level = level,
                    Text = title
                });
                continue;
            }

            textLines.Add(line);
        }

        FlushText();
        return blocks;
    }

    private static string CreateNoteFromPlainText(string fullParent, string text)
    {
        lock (Gate)
        {
            try
            {
                var now = DateTime.Now;
                var (cleanName, filePath) = AllocateTimestampNotePath(fullParent, now);
                var body = Serialize(ParseClipboardPlainTextToBlocks(text));
                var content = PrependFrontmatter(
                    [$"create-time: {now.ToString(CreateTimeFormat, CultureInfo.InvariantCulture)}"],
                    body);
                File.WriteAllText(filePath, content, Utf8NoBom);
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

    private static string CreateNoteFromBitmap(string fullParent, BitmapSource bitmap)
    {
        lock (Gate)
        {
            try
            {
                var now = DateTime.Now;
                var (cleanName, filePath) = AllocateTimestampNotePath(fullParent, now);
                var assetsDir = GetNoteAssetDir(filePath);
                Directory.CreateDirectory(assetsDir);

                var imgFileName = $"img_{now:yyyyMMdd_HHmmss}_{Guid.NewGuid().ToString("N")[..6]}.png";
                var imgFullPath = Path.Combine(assetsDir, imgFileName);
                var encoder = new PngBitmapEncoder();
                encoder.Frames.Add(BitmapFrame.Create(bitmap));
                using (var stream = File.Create(imgFullPath))
                    encoder.Save(stream);

                var body = Serialize([new NoteBlock { Type = "image", File = imgFileName, Path = imgFullPath }]);
                var content = PrependFrontmatter(
                    [$"create-time: {now.ToString(CreateTimeFormat, CultureInfo.InvariantCulture)}"],
                    body);
                var innerPath = GetInnerNotePath(filePath);
                File.WriteAllText(innerPath, content, Utf8NoBom);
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

    private static string CreateNoteFromInternalClipboard(string fullParent, InternalClipboardEntry entry)
    {
        lock (Gate)
        {
            try
            {
                var now = DateTime.Now;
                var (cleanName, filePath) = AllocateTimestampNotePath(fullParent, now);
                var blocks = new List<NoteBlock>(entry.Blocks.Count);
                var hasImages = false;

                foreach (var item in entry.Blocks)
                {
                    if (item.Type == "image")
                    {
                        var hasBytes = item.ImageBytes is { Length: > 0 };
                        var hasFile = !string.IsNullOrEmpty(item.SourceImagePath) && File.Exists(item.SourceImagePath);
                        if (!hasBytes && !hasFile)
                            continue;

                        var assetsDir = GetNoteAssetDir(filePath);
                        Directory.CreateDirectory(assetsDir);
                        var ext = !string.IsNullOrWhiteSpace(item.ImageExt)
                            ? item.ImageExt
                            : Path.GetExtension(item.SourceImagePath);
                        if (string.IsNullOrWhiteSpace(ext))
                            ext = ".png";
                        var imgName = $"img_{now:yyyyMMdd_HHmmss}_{Guid.NewGuid().ToString("N")[..6]}{ext}";
                        var destPath = Path.Combine(assetsDir, imgName);

                        if (hasBytes)
                        {
                            File.WriteAllBytes(destPath, item.ImageBytes!);
                            if (!string.IsNullOrEmpty(item.AnnotJson))
                            {
                                try { File.WriteAllText(GetAnnotationPath(destPath), item.AnnotJson, Utf8NoBom); } catch { }
                            }
                        }
                        else
                        {
                            File.Copy(item.SourceImagePath, destPath, overwrite: false);
                            var srcAnnot = GetAnnotationPath(item.SourceImagePath);
                            if (File.Exists(srcAnnot))
                            {
                                try { File.Copy(srcAnnot, GetAnnotationPath(destPath), overwrite: true); } catch { }
                            }
                        }

                        hasImages = true;
                        blocks.Add(new NoteBlock { Type = "image", File = imgName, Path = destPath });
                    }
                    else if (item.Type == "heading" || item.Type == "close")
                    {
                        blocks.Add(new NoteBlock { Type = item.Type, Level = item.Level, Text = item.Text ?? "" });
                    }
                    else if (item.Type == "divider")
                    {
                        blocks.Add(new NoteBlock { Type = "text", Text = "---" });
                    }
                    else if (item.Type == "math")
                    {
                        blocks.Add(new NoteBlock { Type = "text", Text = $"$$\n{item.Text}\n$$" });
                    }
                    else if (item.Type == "code")
                    {
                        var tabs = new string('\t', Math.Max(0, item.TabLevel));
                        var codeLines = (item.Text ?? "").Replace("\r\n", "\n").Replace('\r', '\n')
                            .Split('\n')
                            .Select(l => tabs + l);
                        blocks.Add(new NoteBlock
                        {
                            Type = "text",
                            Text = $"{tabs}```{item.Lang}\n{string.Join("\n", codeLines)}\n{tabs}```"
                        });
                    }
                    else if (item.Type == "table" && item.Rows is { Count: > 0 })
                    {
                        var tabs = new string('\t', Math.Max(0, item.TabLevel));
                        if (string.Equals(item.Syntax, "md", StringComparison.OrdinalIgnoreCase))
                        {
                            var maxCols = Math.Max(1, item.Rows.Max(r => r?.Count ?? 0));
                            string FormatMdRow(List<string>? row)
                            {
                                var cells = new List<string>(maxCols);
                                for (var c = 0; c < maxCols; c++)
                                {
                                    var val = row != null && c < row.Count ? (row[c] ?? "") : "";
                                    cells.Add(val.Replace("|", "\\|").Replace("\r\n", "<br>").Replace("\n", "<br>").Replace("\r", "<br>"));
                                }
                                return $"{tabs}| {string.Join(" | ", cells)} |";
                            }
                            var mdLines = new List<string>(item.Rows.Count + 1)
                            {
                                FormatMdRow(item.Rows[0]),
                                $"{tabs}| {string.Join(" | ", Enumerable.Repeat("---", maxCols))} |"
                            };
                            for (var r = 1; r < item.Rows.Count; r++)
                                mdLines.Add(FormatMdRow(item.Rows[r]));
                            blocks.Add(new NoteBlock { Type = "text", Text = string.Join("\n", mdLines) });
                        }
                        else
                        {
                            var rowLines = item.Rows.Select(r => tabs + string.Join("\t", r.Select(c => (c ?? "").Replace('\t', ' ').Replace("\r\n", "<br>").Replace("\n", "<br>").Replace("\r", "<br>"))));
                            blocks.Add(new NoteBlock
                            {
                                Type = "text",
                                Text = $"{tabs}@table\n{string.Join("\n", rowLines)}\n{tabs}@end"
                            });
                        }
                    }
                    else
                    {
                        blocks.Add(new NoteBlock { Type = "text", Text = item.Text ?? "" });
                    }
                }

                if (blocks.Count == 0)
                    return Fail("empty");

                var body = Serialize(blocks);
                var content = PrependFrontmatter(
                    [$"create-time: {now.ToString(CreateTimeFormat, CultureInfo.InvariantCulture)}"],
                    body);
                var physical = hasImages ? GetInnerNotePath(filePath) : filePath;
                var physicalParent = Path.GetDirectoryName(physical);
                if (!string.IsNullOrEmpty(physicalParent))
                    Directory.CreateDirectory(physicalParent);
                File.WriteAllText(physical, content, Utf8NoBom);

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

    public static async Task<string> SetInternalClipboardAsync(string json)
    {
        InternalClipboardPayload? payload;
        try
        {
            payload = JsonSerializer.Deserialize<InternalClipboardPayload>(json ?? "", Options);
        }
        catch
        {
            return Fail("invalid-json");
        }

        if (payload == null || payload.Blocks == null || payload.Blocks.Count == 0)
            return Fail("empty");

        var (stored, imageCount) = await Task.Run(() => BuildInternalClipboardBlocks(payload));
        if (stored.Count == 0)
            return Fail("empty");

        var sysText = payload.Text ?? "";
        var hasSystemPayload = sysText.Length > 0 || (payload.Images is { Count: > 0 });
        var entry = new InternalClipboardEntry(GetClipboardSequenceNumber(), stored, isWritingSystemClipboard: hasSystemPayload);
        lock (Gate)
        {
            _internalClipboard = entry;
        }

        var systemCopied = false;
        var systemImageCount = 0;
        var hasText = sysText.Length > 0;
        if (hasSystemPayload)
        {
            try
            {
                var sysRes = await WriteMixedToSystemClipboardAsync(payload.RootDir, payload.NotePath, sysText, payload.Images);
                systemCopied = sysRes.Ok;
                systemImageCount = sysRes.CopiedImages;
                hasText = sysRes.HasText;
            }
            finally
            {
                var finalSeq = GetClipboardSequenceNumber();
                lock (Gate)
                {
                    if (ReferenceEquals(_internalClipboard, entry))
                    {
                        entry.ClipboardSeq = finalSeq;
                        entry.IsWritingSystemClipboard = false;
                    }
                }
            }
        }

        return JsonSerializer.Serialize(new
        {
            ok = true,
            imageCount,
            blockCount = stored.Count,
            systemCopied,
            systemImageCount,
            hasText
        }, Options);
    }

    private static (List<InternalClipboardBlock> Stored, int ImageCount) BuildInternalClipboardBlocks(InternalClipboardPayload payload)
    {
        var hasNote = TryResolveNotePath(payload.RootDir, payload.NotePath, out _, out var fullNote);
        var stored = new List<InternalClipboardBlock>(payload.Blocks!.Count);
        var imageCount = 0;

        foreach (var block in payload.Blocks)
        {
            if (block == null)
                continue;

            if (block.Type == "image")
            {
                string fullImg = "";
                byte[]? imgBytes = null;
                string? annotJson = null;

                if (hasNote && TryResolveAssetPath(fullNote, block.File ?? block.Path, out var resolved))
                {
                    fullImg = resolved;
                    if (File.Exists(resolved))
                    {
                        try { imgBytes = File.ReadAllBytes(resolved); } catch { }
                        var srcAnnot = GetAnnotationPath(resolved);
                        if (File.Exists(srcAnnot))
                        {
                            try { annotJson = File.ReadAllText(srcAnnot, Utf8NoBom); } catch { }
                        }
                    }
                    else
                    {
                        lock (Gate)
                        {
                            if (TryTakeAssetFromTrash(resolved, out var trashedBytes, out var trashedAnnot))
                            {
                                imgBytes = trashedBytes;
                                annotJson = trashedAnnot;
                            }
                        }
                    }
                }
                else if (!string.IsNullOrWhiteSpace(block.Path) && File.Exists(block.Path))
                {
                    fullImg = Path.GetFullPath(block.Path);
                    try { imgBytes = File.ReadAllBytes(fullImg); } catch { }
                    var srcAnnot = GetAnnotationPath(fullImg);
                    if (File.Exists(srcAnnot))
                    {
                        try { annotJson = File.ReadAllText(srcAnnot, Utf8NoBom); } catch { }
                    }
                }

                if (string.IsNullOrEmpty(fullImg) || imgBytes == null || imgBytes.Length == 0)
                    continue;

                var ext = Path.GetExtension(fullImg);
                if (string.IsNullOrWhiteSpace(ext))
                    ext = ".png";

                stored.Add(new InternalClipboardBlock
                {
                    Type = "image",
                    SourceImagePath = fullImg,
                    ImageBytes = imgBytes,
                    ImageExt = ext,
                    AnnotJson = annotJson
                });
                imageCount++;
            }
            else
            {
                stored.Add(new InternalClipboardBlock
                {
                    Type = string.IsNullOrWhiteSpace(block.Type) ? "text" : block.Type,
                    Level = block.Level,
                    Text = block.Text ?? "",
                    TabLevel = block.TabLevel,
                    Lang = block.Lang ?? "",
                    Rows = block.Rows?.Select(r => new List<string>(r ?? [])).ToList(),
                    Syntax = block.Syntax ?? ""
                });
            }
        }

        return (stored, imageCount);
    }

    public static string PasteInternalClipboard(string? rootDir, string? notePath)
    {
        if (!TryResolveNotePath(rootDir, notePath, out _, out var fullNote))
            return Fail("invalid-path");

        InternalClipboardEntry? entry;
        var currentSeq = GetClipboardSequenceNumber();
        lock (Gate)
        {
            entry = _internalClipboard;
            if (entry == null || (!entry.IsWritingSystemClipboard && entry.ClipboardSeq != currentSeq))
            {
                _internalClipboard = null;
                return Fail("empty");
            }
        }

        var resultBlocks = new List<NoteBlock>(entry.Blocks.Count);
        lock (Gate)
        {
            try
            {
                foreach (var item in entry.Blocks)
                {
                    if (item.Type == "image")
                    {
                        var hasBytes = item.ImageBytes is { Length: > 0 };
                        var hasFile = !string.IsNullOrEmpty(item.SourceImagePath) && File.Exists(item.SourceImagePath);
                        if (!hasBytes && !hasFile)
                            continue;

                        var assetsDir = GetNoteAssetDir(fullNote);
                        Directory.CreateDirectory(assetsDir);
                        var ext = !string.IsNullOrWhiteSpace(item.ImageExt)
                            ? item.ImageExt
                            : Path.GetExtension(item.SourceImagePath);
                        if (string.IsNullOrWhiteSpace(ext))
                            ext = ".png";
                        var fileName = $"img_{DateTime.Now:yyyyMMdd_HHmmss}_{Guid.NewGuid().ToString("N")[..6]}{ext}";
                        var destPath = Path.Combine(assetsDir, fileName);

                        if (hasBytes)
                        {
                            File.WriteAllBytes(destPath, item.ImageBytes!);
                            if (!string.IsNullOrEmpty(item.AnnotJson))
                            {
                                try { File.WriteAllText(GetAnnotationPath(destPath), item.AnnotJson, Utf8NoBom); } catch { }
                            }
                        }
                        else
                        {
                            File.Copy(item.SourceImagePath, destPath, overwrite: false);
                            var srcAnnot = GetAnnotationPath(item.SourceImagePath);
                            if (File.Exists(srcAnnot))
                            {
                                try { File.Copy(srcAnnot, GetAnnotationPath(destPath), overwrite: true); } catch { }
                            }
                        }

                        var (rects, crop) = ReadImageAnnotations(destPath);
                        resultBlocks.Add(new NoteBlock
                        {
                            Type = "image",
                            File = fileName,
                            Path = destPath,
                            Rects = rects,
                            Crop = crop
                        });
                    }
                    else
                    {
                        resultBlocks.Add(new NoteBlock
                        {
                            Type = item.Type,
                            Level = item.Level,
                            Text = item.Text,
                            TabLevel = item.TabLevel,
                            Lang = item.Lang,
                            Rows = item.Rows?.Select(r => new List<string>(r)).ToList(),
                            Syntax = item.Syntax
                        });
                    }
                }
            }
            catch (Exception ex)
            {
                return Fail(ex.Message);
            }
        }

        if (resultBlocks.Count == 0)
            return Fail("empty");

        return JsonSerializer.Serialize(new { ok = true, blocks = resultBlocks }, Options);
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

        var res = await WriteMixedToSystemClipboardAsync(payload.RootDir, payload.NotePath, payload.Text ?? "", payload.Images);
        if (!res.Ok)
            return Fail(res.Reason ?? "clipboard-busy");

        return JsonSerializer.Serialize(new
        {
            ok = true,
            imageCount = res.CopiedImages,
            hasText = res.HasText,
            textCopied = res.TextCopied
        }, Options);
    }

    private sealed record MixedWriteResult(bool Ok, int CopiedImages, bool HasText, bool TextCopied, string? Reason = null);

    private static async Task<MixedWriteResult> WriteMixedToSystemClipboardAsync(
        string? rootDir,
        string? notePath,
        string text,
        List<string>? images)
    {
        var resolvedImages = new List<string>();
        if (images != null && TryResolveNotePath(rootDir, notePath, out _, out var fullNote))
        {
            foreach (var item in images)
            {
                if (TryResolveAssetPath(fullNote, item, out var full) && File.Exists(full))
                    resolvedImages.Add(full);
            }
        }

        if (resolvedImages.Count == 0 && text.Length == 0)
            return new MixedWriteResult(false, 0, false, false, "empty");

        await ClipboardGate.WaitAsync();
        try
        {
            // Pure text copy.
            if (resolvedImages.Count == 0)
            {
                var okText = await TrySetTextAndWaitHistoryAsync(text, waitForHistory: false);
                return okText
                    ? new MixedWriteResult(true, 0, true, true)
                    : new MixedWriteResult(false, 0, true, false, "clipboard-busy");
            }

            // Single image only.
            if (resolvedImages.Count == 1 && text.Length == 0)
            {
                var preloaded = await Task.Run(() => PreloadImagePayload(resolvedImages[0]));
                if (preloaded == null)
                    return new MixedWriteResult(false, 0, false, false, "missing");

                var okImg = await TrySetImageAndWaitHistoryAsync(preloaded, waitForHistory: false);
                return okImg
                    ? new MixedWriteResult(true, 1, false, false)
                    : new MixedWriteResult(false, 0, false, false, "clipboard-busy");
            }

            // Start parallel PNG + CF_DIB preloading off the UI thread immediately so it overlaps with writing text first.
            var preloadTask = Task.WhenAll(resolvedImages.Select(path => Task.Run(() => PreloadImagePayload(path))));

            // Order: write text FIRST, then images in reverse order (picture-N -> ... -> picture-1).
            var hasText = text.Length > 0;
            var textCopied = false;
            if (hasText)
            {
                textCopied = await TrySetTextAndWaitHistoryAsync(text, waitForHistory: true);
                if (!textCopied)
                    return new MixedWriteResult(false, 0, hasText, false, "clipboard-busy");
            }

            var preloadedList = await preloadTask;

            var copiedImages = 0;
            for (var i = preloadedList.Length - 1; i >= 0; i--)
            {
                var preloaded = preloadedList[i];
                if (preloaded == null)
                    continue;

                var hasMore = i > 0;
                var ok = await TrySetImageAndWaitHistoryAsync(preloaded, waitForHistory: hasMore);
                if (ok)
                    copiedImages++;
            }

            if (copiedImages == 0 && !textCopied)
                return new MixedWriteResult(false, 0, hasText, false, "clipboard-busy");

            return new MixedWriteResult(true, copiedImages, hasText, textCopied);
        }
        finally
        {
            ClipboardGate.Release();
        }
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

        await ClipboardGate.WaitAsync();
        try
        {
            return await TrySetImageAndWaitHistoryAsync(preloaded, waitForHistory: false)
                ? JsonSerializer.Serialize(new { ok = true }, Options)
                : Fail("clipboard-busy");
        }
        finally
        {
            ClipboardGate.Release();
        }
    }

    private static PreloadedImage? PreloadImagePayload(string fullPath)
    {
        try
        {
            var bytes = File.ReadAllBytes(fullPath);
            using var ms = new MemoryStream(bytes, writable: false);
            var decoder = BitmapDecoder.Create(ms, BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnLoad);
            var frame = decoder.Frames[0];

            var isPng = bytes.Length >= 8
                && bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47;
            if (!isPng)
            {
                using var pngOut = new MemoryStream();
                var encoder = new PngBitmapEncoder();
                encoder.Frames.Add(frame);
                encoder.Save(pngOut);
                bytes = pngOut.ToArray();
            }

            var dibBytes = BuildDibBytes(frame);
            return new PreloadedImage(dibBytes, bytes);
        }
        catch
        {
            return null;
        }
    }

    private static byte[] BuildDibBytes(BitmapSource source)
    {
        var width = source.PixelWidth;
        var height = source.PixelHeight;
        BitmapSource converted = source.Format == PixelFormats.Pbgra32
            ? source
            : new FormatConvertedBitmap(source, PixelFormats.Pbgra32, null, 0);

        var stride = width * 4;
        var pixels = new byte[stride * height];
        converted.CopyPixels(pixels, stride, 0);

        const int headerSize = 40;
        var dib = new byte[headerSize + pixels.Length];
        BinaryPrimitives.WriteInt32LittleEndian(dib.AsSpan(0, 4), headerSize);
        BinaryPrimitives.WriteInt32LittleEndian(dib.AsSpan(4, 4), width);
        BinaryPrimitives.WriteInt32LittleEndian(dib.AsSpan(8, 4), height);
        BinaryPrimitives.WriteInt16LittleEndian(dib.AsSpan(12, 2), 1);
        BinaryPrimitives.WriteInt16LittleEndian(dib.AsSpan(14, 2), 32);
        BinaryPrimitives.WriteInt32LittleEndian(dib.AsSpan(16, 4), 0); // BI_RGB
        BinaryPrimitives.WriteInt32LittleEndian(dib.AsSpan(20, 4), pixels.Length);

        // Write bottom-up rows and composite premultiplied alpha onto white for legacy CF_DIB consumers.
        for (var y = 0; y < height; y++)
        {
            var srcOffset = (height - 1 - y) * stride;
            var dstOffset = headerSize + y * stride;
            for (var x = 0; x < stride; x += 4)
            {
                var a = pixels[srcOffset + x + 3];
                if (a == 255)
                {
                    dib[dstOffset + x] = pixels[srcOffset + x];
                    dib[dstOffset + x + 1] = pixels[srcOffset + x + 1];
                    dib[dstOffset + x + 2] = pixels[srcOffset + x + 2];
                    dib[dstOffset + x + 3] = 255;
                }
                else
                {
                    var inv = 255 - a;
                    dib[dstOffset + x] = (byte)Math.Min(255, pixels[srcOffset + x] + inv);
                    dib[dstOffset + x + 1] = (byte)Math.Min(255, pixels[srcOffset + x + 1] + inv);
                    dib[dstOffset + x + 2] = (byte)Math.Min(255, pixels[srcOffset + x + 2] + inv);
                    dib[dstOffset + x + 3] = 255;
                }
            }
        }

        return dib;
    }

    private static Task<bool> TrySetTextAndWaitHistoryAsync(string text, bool waitForHistory)
    {
        var textBytes = Encoding.Unicode.GetBytes(text + "\0");
        return TrySetWin32ClipboardAsync(
            [(CfUnicodeText, textBytes)],
            waitForHistory,
            historyTimeoutMs: 600);
    }

    private static Task<bool> TrySetImageAndWaitHistoryAsync(PreloadedImage preloaded, bool waitForHistory)
    {
        var formats = new List<(uint Format, byte[] Data)>(2)
        {
            (CfDib, preloaded.DibBytes)
        };
        if (CfPng != 0 && preloaded.PngBytes.Length > 0)
            formats.Add((CfPng, preloaded.PngBytes));

        return TrySetWin32ClipboardAsync(
            formats,
            waitForHistory,
            historyTimeoutMs: 750);
    }

    private static async Task<bool> TrySetWin32ClipboardAsync(
        IReadOnlyList<(uint Format, byte[] Data)> formats,
        bool waitForHistory,
        int historyTimeoutMs)
    {
        var historyEnabled = false;
        TaskCompletionSource<bool>? historyTcs = null;
        EventHandler<Windows.ApplicationModel.DataTransfer.ClipboardHistoryChangedEventArgs>? historyHandler = null;

        if (waitForHistory)
        {
            try
            {
                historyEnabled = WinRtClipboard.IsHistoryEnabled();
                if (historyEnabled)
                {
                    historyTcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                    historyHandler = (_, _) => historyTcs.TrySetResult(true);
                    WinRtClipboard.HistoryChanged += historyHandler;
                }
            }
            catch
            {
                historyEnabled = false;
                historyTcs = null;
                historyHandler = null;
            }
        }

        try
        {
            var written = false;
            for (var attempt = 0; attempt < 80; attempt++)
            {
                written = await OnUiBool(() => WriteWin32ClipboardCore(formats));
                if (written)
                    break;

                await Task.Delay(12);
            }

            if (!written)
                return false;

            if (waitForHistory)
            {
                if (historyEnabled && historyTcs != null)
                {
                    await Task.WhenAny(historyTcs.Task, Task.Delay(historyTimeoutMs));
                }
                else
                {
                    await Task.Delay(120);
                }
            }

            return true;
        }
        finally
        {
            if (historyHandler != null)
            {
                try { WinRtClipboard.HistoryChanged -= historyHandler; } catch { }
            }
        }
    }

    private static bool WriteWin32ClipboardCore(IReadOnlyList<(uint Format, byte[] Data)> formats)
    {
        var hwnd = GetOwnerWindowHandle();
        if (!OpenClipboard(hwnd))
            return false;

        try
        {
            if (!EmptyClipboard())
                return false;

            var anyWritten = false;
            foreach (var (format, data) in formats)
            {
                if (format == 0 || data.Length == 0)
                    continue;

                var hMem = GlobalAlloc(GmemMoveable, (UIntPtr)data.Length);
                if (hMem == IntPtr.Zero)
                    continue;

                var ptr = GlobalLock(hMem);
                if (ptr == IntPtr.Zero)
                {
                    GlobalFree(hMem);
                    continue;
                }

                try
                {
                    Marshal.Copy(data, 0, ptr, data.Length);
                }
                finally
                {
                    GlobalUnlock(hMem);
                }

                if (SetClipboardData(format, hMem) == IntPtr.Zero)
                {
                    GlobalFree(hMem);
                }
                else
                {
                    anyWritten = true;
                }
            }

            return anyWritten;
        }
        finally
        {
            CloseClipboard();
        }
    }

    private static IntPtr GetOwnerWindowHandle()
    {
        try
        {
            var app = Application.Current;
            if (app == null)
                return IntPtr.Zero;

            Window? target = null;
            foreach (Window w in app.Windows)
            {
                if (w.IsActive)
                {
                    target = w;
                    break;
                }
            }
            target ??= app.MainWindow;
            if (target == null)
                return IntPtr.Zero;

            return new WindowInteropHelper(target).Handle;
        }
        catch
        {
            return IntPtr.Zero;
        }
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

    private sealed record PreloadedImage(byte[] DibBytes, byte[] PngBytes);

    private sealed class InternalClipboardEntry
    {
        public uint ClipboardSeq { get; set; }
        public bool IsWritingSystemClipboard { get; set; }
        public List<InternalClipboardBlock> Blocks { get; }

        public InternalClipboardEntry(uint clipboardSeq, List<InternalClipboardBlock> blocks, bool isWritingSystemClipboard)
        {
            ClipboardSeq = clipboardSeq;
            Blocks = blocks;
            IsWritingSystemClipboard = isWritingSystemClipboard;
        }
    }

    private sealed class InternalClipboardPayload
    {
        public string? RootDir { get; set; }
        public string? NotePath { get; set; }
        public List<InternalClipboardBlock>? Blocks { get; set; }
        public string? Text { get; set; }
        public List<string>? Images { get; set; }
    }

    private sealed class InternalClipboardBlock
    {
        public string Type { get; set; } = "text";
        public int Level { get; set; }
        public string Text { get; set; } = "";
        public int TabLevel { get; set; }
        public string Lang { get; set; } = "";
        public string? File { get; set; }
        public string? Path { get; set; }
        public string SourceImagePath { get; set; } = "";
        public byte[]? ImageBytes { get; set; }
        public string? ImageExt { get; set; }
        public string? AnnotJson { get; set; }
        public List<List<string>>? Rows { get; set; }
        public string Syntax { get; set; } = "";
    }

    private sealed class MixedCopyPayload
    {
        public string? RootDir { get; set; }
        public string? NotePath { get; set; }
        public string? Text { get; set; }
        public List<string>? Images { get; set; }
    }
}
