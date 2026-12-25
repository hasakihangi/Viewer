using System.Runtime.InteropServices;

namespace Viewer.Host;

internal static class PathUtil
{
    public static readonly HashSet<string> ImageExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"
    };

    public static readonly HashSet<string> AudioExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".mp3", ".flac", ".wav", ".m4a", ".aac", ".ogg"
    };

    public static readonly HashSet<string> VideoExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".mp4", ".m4v", ".webm", ".mov"
    };

    public static readonly string[] CoverExtensions = [".jpg", ".jpeg", ".png", ".webp"];

    [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)]
    private static extern int StrCmpLogicalW(string psz1, string psz2);

    public static int NaturalCompare(string? a, string? b) => StrCmpLogicalW(a ?? "", b ?? "");

    public static bool IsImage(string path) => ImageExtensions.Contains(Path.GetExtension(path));

    public static bool IsAudio(string path) => AudioExtensions.Contains(Path.GetExtension(path));

    public static bool IsVideo(string path) => VideoExtensions.Contains(Path.GetExtension(path));

    public static bool IsBrowseMedia(string path) => IsImage(path) || IsAudio(path) || IsVideo(path);

    public static bool IsRoot(string path)
    {
        var full = Path.GetFullPath(path);
        var root = Path.GetPathRoot(full);
        if (string.IsNullOrEmpty(root))
            return true;
        return string.Equals(TrimEnd(full), TrimEnd(root), StringComparison.OrdinalIgnoreCase);
    }

    public static string NormalizeDirectory(string path)
    {
        var full = Path.GetFullPath(path);
        if (IsRoot(full))
            return Path.GetPathRoot(full) ?? full;
        return TrimEnd(full);
    }

    public static string? Parent(string path)
    {
        var full = Path.GetFullPath(path);
        if (IsRoot(full))
            return null;
        return Directory.GetParent(full)?.FullName;
    }

    public static string DisplayName(string path)
    {
        var full = Path.GetFullPath(path);
        if (IsRoot(full))
            return (Path.GetPathRoot(full) ?? full).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);

        return Path.GetFileName(TrimEnd(full));
    }

    public static List<PathCrumb> Crumbs(string path)
    {
        var full = Path.GetFullPath(path);
        var root = Path.GetPathRoot(full) ?? full;
        var crumbs = new List<PathCrumb>
        {
            new(DisplayName(root), root.EndsWith('\\') || root.EndsWith('/') ? root : root + Path.DirectorySeparatorChar)
        };

        if (IsRoot(full))
        {
            crumbs[0] = new PathCrumb(DisplayName(full), Path.GetPathRoot(full) ?? full);
            return crumbs;
        }

        var rest = full[root.Length..].Trim(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        var current = root;
        foreach (var part in rest.Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar, StringSplitOptions.RemoveEmptyEntries))
        {
            current = Path.Combine(current, part);
            crumbs.Add(new PathCrumb(part, current));
        }

        return crumbs;
    }

    public static string PicturesFolder()
    {
        var pictures = Environment.GetFolderPath(Environment.SpecialFolder.MyPictures);
        if (!string.IsNullOrWhiteSpace(pictures) && Directory.Exists(pictures))
            return pictures;

        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        if (!string.IsNullOrWhiteSpace(home) && Directory.Exists(home))
            return home;

        return Path.GetPathRoot(Environment.SystemDirectory) ?? "C:\\";
    }

    private static string TrimEnd(string path) =>
        path.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
}

internal readonly record struct PathCrumb(string Name, string Path);
