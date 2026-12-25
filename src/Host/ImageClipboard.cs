using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Media.Imaging;

namespace Viewer.Host;

internal static class ImageClipboard
{
    private const string ListFormat = "Viewer.ImageList";

    private static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    };

    public static Task<string> Stage(string json) => OnUi(() => StageCore(json));

    public static Task<string> Kind() => OnUi(KindCore);

    public static Task<string> Paste(string directory) => OnUi(() => PasteCore(directory));

    public static Task<string> MoveInto(string json) => Task.Run(() => MoveIntoCore(json));

    public static Task<string> CopyInto(string json) => Task.Run(() => TransferIntoCore(json, "copy"));

    public static string CreateFolder(string directory, string name)
    {
        try
        {
            var folder = PathUtil.NormalizeDirectory(directory);
            if (!Directory.Exists(folder))
                return Fail(Localizer.T("fs.destMissing"));

            var error = ValidateFolderName(name, out var clean);
            if (error != null)
                return Fail(error);

            var created = Path.Combine(folder, clean);
            if (Taken(created))
                return Fail(Localizer.T("fs.alreadyExists"));

            Directory.CreateDirectory(created);
            return Result("create", [created]);
        }
        catch
        {
            return Fail(Localizer.T("fs.createFolderFailed"));
        }
    }

    public static string RenameFolder(string path, string newName)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(path))
                return Fail(Localizer.T("fs.folderNotFound"));
            var full = PathUtil.NormalizeDirectory(path);
            if (PathUtil.IsRoot(full) || !Directory.Exists(full))
                return Fail(Localizer.T("fs.cannotRenameFolder"));

            var error = ValidateFolderName(newName, out var clean);
            if (error != null)
                return Fail(error);

            var parent = PathUtil.Parent(full);
            if (string.IsNullOrEmpty(parent))
                return Fail(Localizer.T("fs.cannotRenameFolder"));

            var target = Path.Combine(parent, clean);
            if (string.Equals(full, target, StringComparison.Ordinal))
                return JsonSerializer.Serialize(new { ok = true, path = full, name = clean }, Options);

            var caseOnly = string.Equals(full, target, StringComparison.OrdinalIgnoreCase);
            if (!caseOnly && Taken(target))
                return Fail(Localizer.T("fs.alreadyExists"));

            if (caseOnly)
            {
                var temp = Path.Combine(parent, ".viewer-rename-" + Guid.NewGuid().ToString("N"));
                Directory.Move(full, temp);
                Directory.Move(temp, target);
            }
            else
            {
                Directory.Move(full, target);
            }

            ImageTagStore.OnDirectoryRenamedOrMoved(full, target);
            return JsonSerializer.Serialize(new { ok = true, path = target, name = clean }, Options);
        }
        catch
        {
            return Fail(Localizer.T("fs.folderInUse"));
        }
    }

    private static string? ValidateFolderName(string? name, out string clean)
    {
        clean = (name ?? "").Trim();
        if (clean.Length == 0)
            return Localizer.T("fs.nameEmpty");
        if (clean is "." or "..")
            return Localizer.T("fs.nameInvalid");
        if (clean.EndsWith('.') || clean.EndsWith(' '))
            return Localizer.T("fs.nameTrailingDotOrSpace");
        var invalid = Path.GetInvalidFileNameChars();
        if (clean.IndexOfAny(invalid) >= 0 || clean.Contains('/') || clean.Contains('\\'))
            return Localizer.T("fs.nameIllegalChars");
        return null;
    }

    private static string StageCore(string json)
    {
        Staged? staged;
        try
        {
            staged = JsonSerializer.Deserialize<Staged>(json ?? "", Options);
        }
        catch
        {
            staged = null;
        }

        if (staged == null || (staged.Op != "copy" && staged.Op != "cut"))
            return Fail();

        var paths = CleanPaths(staged.Paths);
        if (paths.Count == 0)
            return Fail();

        staged.Paths = paths;
        var payload = JsonSerializer.Serialize(staged, Options);
        var data = new DataObject();
        data.SetData(ListFormat, payload);
        if (staged.Op == "copy" && paths.Count == 1 && File.Exists(paths[0]) && PathUtil.IsImage(paths[0]) && TryLoad(paths[0], out var bitmap))
        {
            data.SetImage(bitmap);
            var png = new MemoryStream();
            var encoder = new PngBitmapEncoder();
            encoder.Frames.Add(BitmapFrame.Create(bitmap));
            encoder.Save(png);
            png.Position = 0;
            data.SetData("PNG", png, false);
        }

        if (!TrySet(data))
            return Fail();
        return Ok();
    }

    private static string KindCore()
    {
        try
        {
            if (ReadStaged() != null)
                return "files";
            if (Clipboard.ContainsImage() || Clipboard.ContainsData("PNG"))
                return "image";
        }
        catch
        {
            // Clipboard is busy.
        }

        return "";
    }

    private static string PasteCore(string directory)
    {
        string folder;
        try
        {
            folder = PathUtil.NormalizeDirectory(directory);
        }
        catch
        {
            return Fail();
        }

        if (!Directory.Exists(folder))
            return Fail();

        var staged = ReadStaged();
        if (staged != null)
            return PasteFiles(folder, staged, updateClipboard: true);

        if (!TryReadBitmap(out var bitmap) || bitmap == null)
            return Fail();

        try
        {
            var destination = UniquePath(folder, Localizer.T("fs.defaultImageName"), directory: false);
            var encoder = new PngBitmapEncoder();
            encoder.Frames.Add(BitmapFrame.Create(bitmap));
            using (var stream = File.Create(destination))
                encoder.Save(stream);
            return Result("image", [destination]);
        }
        catch
        {
            return Fail();
        }
    }

    private static string MoveIntoCore(string json) => TransferIntoCore(json, "cut");

    private static string TransferIntoCore(string json, string op)
    {
        MoveRequest? request;
        try
        {
            request = JsonSerializer.Deserialize<MoveRequest>(json ?? "", Options);
        }
        catch
        {
            request = null;
        }

        if (request == null)
            return Fail();

        string folder;
        try
        {
            folder = PathUtil.NormalizeDirectory(request.Directory);
        }
        catch
        {
            return Fail();
        }

        if (!Directory.Exists(folder))
            return Fail();

        var paths = CleanPaths(request.Paths);
        if (paths.Count == 0)
            return Fail();
        return PasteFiles(folder, new Staged { Op = op, Paths = paths }, updateClipboard: false);
    }

    private static string PasteFiles(string folder, Staged staged, bool updateClipboard)
    {
        var made = new List<string>();
        var left = new List<string>();
        foreach (var source in staged.Paths)
        {
            var directory = Directory.Exists(source);
            if (!directory && !File.Exists(source))
                continue;

            string sourceDir;
            try
            {
                sourceDir = PathUtil.NormalizeDirectory(Path.GetDirectoryName(source) ?? "");
            }
            catch
            {
                continue;
            }

            if (directory && IsInside(source, folder))
            {
                left.Add(source);
                continue;
            }

            if (staged.Op == "cut" && string.Equals(sourceDir, folder, StringComparison.OrdinalIgnoreCase))
            {
                left.Add(source);
                continue;
            }

            var destination = "";
            try
            {
                destination = UniquePath(folder, Path.GetFileName(source), directory);
                if (staged.Op == "cut")
                {
                    MoveEntry(source, destination, directory);
                    if (directory)
                        ImageTagStore.OnDirectoryRenamedOrMoved(source, destination);
                    else
                        ImageTagStore.OnFileMoved(source, destination);
                }
                else if (directory)
                    CopyTree(source, destination);
                else
                    File.Copy(source, destination, overwrite: false);
                made.Add(destination);
            }
            catch
            {
                if (directory && destination.Length > 0 && Directory.Exists(destination))
                {
                    try
                    {
                        Directory.Delete(destination, recursive: true);
                    }
                    catch
                    {
                        // Keep a partial copy if it cannot be removed.
                    }
                }
                left.Add(source);
            }
        }

        if (updateClipboard && staged.Op == "cut")
        {
            if (left.Count == 0)
                TryClear();
            else if (made.Count > 0)
                TrySet(new DataObject(ListFormat, JsonSerializer.Serialize(new Staged { Op = "cut", Paths = left }, Options)));
        }

        return made.Count > 0 ? Result(staged.Op, made) : Ok();
    }

    private static Staged? ReadStaged()
    {
        try
        {
            if (!Clipboard.ContainsData(ListFormat))
                return null;
            if (Clipboard.GetData(ListFormat) is not string payload || string.IsNullOrWhiteSpace(payload))
                return null;
            var staged = JsonSerializer.Deserialize<Staged>(payload, Options);
            if (staged == null || (staged.Op != "copy" && staged.Op != "cut"))
                return null;
            staged.Paths = CleanPaths(staged.Paths);
            return staged.Paths.Count == 0 ? null : staged;
        }
        catch
        {
            return null;
        }
    }

    private static List<string> CleanPaths(IEnumerable<string>? paths)
    {
        var clean = new List<string>();
        if (paths == null)
            return clean;
        foreach (var path in paths)
        {
            if (string.IsNullOrWhiteSpace(path))
                continue;
            string full;
            try
            {
                full = Path.GetFullPath(path);
            }
            catch
            {
                continue;
            }

            if (Directory.Exists(full))
            {
                if (PathUtil.IsRoot(full))
                    continue;
                full = PathUtil.NormalizeDirectory(full);
            }
            else if (!File.Exists(full) || !PathUtil.IsBrowseMedia(full))
            {
                continue;
            }
            if (clean.Any(item => string.Equals(item, full, StringComparison.OrdinalIgnoreCase)))
                continue;
            clean.Add(full);
        }

        return clean;
    }

    private static bool TryLoad(string path, out BitmapSource bitmap)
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

    private static bool TryReadBitmap(out BitmapSource? bitmap)
    {
        bitmap = null;
        try
        {
            if (Clipboard.ContainsData("PNG") && Clipboard.GetData("PNG") is MemoryStream png)
            {
                bitmap = BitmapFrame.Create(png, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
                bitmap.Freeze();
                return true;
            }

            if (Clipboard.ContainsImage())
            {
                bitmap = Clipboard.GetImage();
                if (bitmap == null)
                    return false;
                if (bitmap.CanFreeze)
                    bitmap.Freeze();
                return true;
            }
        }
        catch
        {
            bitmap = null;
        }

        return false;
    }

    private static string UniquePath(string folder, string fileName, bool directory)
    {
        var candidate = Path.Combine(folder, fileName);
        if (!Taken(candidate))
            return candidate;

        if (directory)
        {
            for (var i = 2; i < 10000; i++)
            {
                candidate = Path.Combine(folder, fileName + " (" + i + ")");
                if (!Taken(candidate))
                    return candidate;
            }

            return Path.Combine(folder, fileName + " (" + Guid.NewGuid().ToString("N") + ")");
        }

        var name = Path.GetFileNameWithoutExtension(fileName);
        var ext = Path.GetExtension(fileName);
        for (var i = 2; i < 10000; i++)
        {
            candidate = Path.Combine(folder, name + " (" + i + ")" + ext);
            if (!Taken(candidate))
                return candidate;
        }

        return Path.Combine(folder, name + " (" + Guid.NewGuid().ToString("N") + ")" + ext);
    }

    private static bool Taken(string path) => File.Exists(path) || Directory.Exists(path);

    private static bool IsInside(string source, string target)
    {
        var root = PathUtil.NormalizeDirectory(source).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        var item = PathUtil.NormalizeDirectory(target).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        if (string.Equals(root, item, StringComparison.OrdinalIgnoreCase))
            return true;
        return item.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
    }

    private static void CopyTree(string source, string destination)
    {
        Directory.CreateDirectory(destination);
        foreach (var file in Directory.EnumerateFiles(source))
            File.Copy(file, Path.Combine(destination, Path.GetFileName(file)), overwrite: false);
        foreach (var dir in Directory.EnumerateDirectories(source))
            CopyTree(dir, Path.Combine(destination, Path.GetFileName(dir)));
    }

    private static void MoveEntry(string source, string destination, bool directory)
    {
        if (!directory)
        {
            File.Move(source, destination);
            return;
        }

        try
        {
            Directory.Move(source, destination);
        }
        catch (IOException)
        {
            CopyTree(source, destination);
            Directory.Delete(source, recursive: true);
        }
    }

    private static bool TrySet(DataObject data)
    {
        for (var attempt = 0; attempt < 3; attempt++)
        {
            try
            {
                Clipboard.SetDataObject(data, true);
                return true;
            }
            catch (COMException) when (attempt < 2)
            {
                Thread.Sleep(40);
            }
            catch
            {
                return false;
            }
        }

        return false;
    }

    private static void TryClear()
    {
        try
        {
            Clipboard.Clear();
        }
        catch
        {
            // Leave the previous clipboard if it is locked.
        }
    }

    private static Task<string> OnUi(Func<string> work)
    {
        var dispatcher = Application.Current.Dispatcher;
        if (dispatcher.CheckAccess())
            return Task.FromResult(work());
        return dispatcher.InvokeAsync(work).Task;
    }

    private static string Ok() => JsonSerializer.Serialize(new { ok = true }, Options);

    private static string Fail(string? error = null) =>
        string.IsNullOrEmpty(error)
            ? JsonSerializer.Serialize(new { ok = false }, Options)
            : JsonSerializer.Serialize(new { ok = false, error }, Options);

    private static string Result(string op, List<string> paths) =>
        JsonSerializer.Serialize(new { ok = true, op, paths }, Options);

    private sealed class Staged
    {
        public string Op { get; set; } = "";
        public List<string> Paths { get; set; } = [];
    }

    private sealed class MoveRequest
    {
        public string Directory { get; set; } = "";
        public List<string> Paths { get; set; } = [];
    }
}
