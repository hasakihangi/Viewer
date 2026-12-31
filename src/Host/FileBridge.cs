using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Viewer.Host;

[System.Runtime.InteropServices.ComVisible(true)]
public sealed partial class FileBridge
{
    private static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.Never
    };

    public Task<bool> fileExists(string path) => Task.Run(() =>
    {
        try { return !string.IsNullOrWhiteSpace(path) && File.Exists(path); }
        catch { return false; }
    });

    public Task<string> getParent(string path) => Task.Run(() =>
    {
        try
        {
            if (string.IsNullOrWhiteSpace(path))
                return "";
            return PathUtil.Parent(path) ?? "";
        }
        catch
        {
            return "";
        }
    });

    public Task<string> getPicturesFolder() => Task.Run(PathUtil.PicturesFolder);

    public Task<string> revealInExplorer(string path) => Task.Run(() => RevealInExplorer(path));

    public Task<string> pickFolders()
    {
        var dispatcher = System.Windows.Application.Current?.Dispatcher;
        if (dispatcher == null)
            return Task.FromResult("[]");

        return dispatcher.InvokeAsync(() =>
        {
            try
            {
                var dialog = new Microsoft.Win32.OpenFolderDialog
                {
                    Title = Localizer.T("dialog.pickFolder"),
                    Multiselect = true
                };
                var owner = System.Windows.Application.Current?.MainWindow;
                var ok = owner != null ? dialog.ShowDialog(owner) : dialog.ShowDialog();
                if (ok != true)
                    return "[]";

                var paths = new List<string>();
                foreach (var name in dialog.FolderNames ?? [])
                {
                    try
                    {
                        if (Directory.Exists(name))
                            paths.Add(PathUtil.NormalizeDirectory(name));
                    }
                    catch
                    {
                        // Skip a path the dialog could not resolve.
                    }
                }
                return Json(paths);
            }
            catch
            {
                return "[]";
            }
        }).Task;
    }

    public Task<string> pickSingleFolder(string title)
    {
        var dispatcher = System.Windows.Application.Current?.Dispatcher;
        if (dispatcher == null)
            return Task.FromResult("");

        return dispatcher.InvokeAsync(() =>
        {
            try
            {
                var dialog = new Microsoft.Win32.OpenFolderDialog
                {
                    Title = string.IsNullOrWhiteSpace(title) ? Localizer.T("dialog.pickFolder") : title,
                    Multiselect = false
                };
                var owner = System.Windows.Application.Current?.MainWindow;
                var ok = owner != null ? dialog.ShowDialog(owner) : dialog.ShowDialog();
                if (ok != true || string.IsNullOrWhiteSpace(dialog.FolderName))
                    return "";
                return Directory.Exists(dialog.FolderName) ? PathUtil.NormalizeDirectory(dialog.FolderName) : "";
            }
            catch
            {
                return "";
            }
        }).Task;
    }

    public Task<string> detectFolderKind(string folderPath) => Task.Run(() => DetectFolderKind(folderPath));

    private static string RevealInExplorer(string path)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(path))
                return "missing";
            var full = Path.GetFullPath(path);
            if (File.Exists(full))
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = "explorer.exe",
                    Arguments = "/select,\"" + full.Replace("\"", "") + "\"",
                    UseShellExecute = true
                });
                return "ok";
            }
            if (Directory.Exists(full))
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = "explorer.exe",
                    Arguments = "\"" + full.Replace("\"", "") + "\"",
                    UseShellExecute = true
                });
                return "ok";
            }
            return "missing";
        }
        catch
        {
            return "error";
        }
    }

    private static string DetectFolderKind(string folderPath)
    {
        if (string.IsNullOrWhiteSpace(folderPath))
            return Json(new { audio = 0, video = 0, image = 0 });

        string full;
        try
        {
            full = PathUtil.NormalizeDirectory(folderPath);
        }
        catch
        {
            return Json(new { audio = 0, video = 0, image = 0 });
        }

        if (!Directory.Exists(full))
            return Json(new { audio = 0, video = 0, image = 0 });

        int audio = 0;
        int video = 0;
        int image = 0;
        try
        {
            var options = new EnumerationOptions
            {
                RecurseSubdirectories = true,
                IgnoreInaccessible = true,
                AttributesToSkip = FileAttributes.ReparsePoint,
                ReturnSpecialDirectories = false
            };
            foreach (var file in Directory.EnumerateFiles(full, "*", options))
            {
                if (PathUtil.IsAudio(file))
                    audio++;
                else if (PathUtil.IsVideo(file))
                    video++;
                else if (PathUtil.IsImage(file))
                    image++;
            }
        }
        catch
        {
            return Json(new { audio, video, image });
        }

        return Json(new { audio, video, image });
    }

    private static string Json<T>(T value) => JsonSerializer.Serialize(value, Options);
}
