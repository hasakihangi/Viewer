using System.IO;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace Viewer.Host;

internal static class AppIcon
{
    private const int WmSetIcon = 0x0080;
    private static readonly IntPtr IconSmall = IntPtr.Zero;
    private static readonly IntPtr IconBig = new(1);

    private static ImageSource? _defaultImage;
    private static readonly ConditionalWeakTable<Window, WindowIconHandles> HandlesByWindow = new();

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        WriteIndented = true
    };

    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr ExtractAssociatedIcon(IntPtr hInst, string lpIconPath, ref ushort lpiIcon);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr CreateIconFromResourceEx(
        byte[] presbits,
        uint dwResSize,
        bool fIcon,
        uint dwVer,
        int cxDesired,
        int cyDesired,
        uint flags);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool DestroyIcon(IntPtr hIcon);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr LoadIcon(IntPtr hInstance, IntPtr lpIconName);

    public static IntPtr CreateTrayHIcon()
    {
        if (HasCustom)
        {
            try
            {
                var pngBytes = File.ReadAllBytes(AppPaths.AppIconFile);
                var hIcon = CreateIconFromResourceEx(pngBytes, (uint)pngBytes.Length, true, 0x00030000, 32, 32, 0);
                if (hIcon != IntPtr.Zero)
                    return hIcon;
            }
            catch
            {
                // Fall back to executable icon.
            }
        }

        try
        {
            var exe = Environment.ProcessPath;
            if (!string.IsNullOrEmpty(exe))
            {
                ushort idx = 0;
                var hIcon = ExtractAssociatedIcon(IntPtr.Zero, exe, ref idx);
                if (hIcon != IntPtr.Zero)
                    return hIcon;
            }
        }
        catch
        {
            // Fall back to default application icon.
        }

        return LoadIcon(IntPtr.Zero, new IntPtr(32512)); // IDI_APPLICATION
    }

    public static event Action? Changed;

    public static bool HasCustom => File.Exists(AppPaths.AppIconFile);

    public static long CustomStamp => HasCustom ? File.GetLastWriteTimeUtc(AppPaths.AppIconFile).Ticks : 0;

    public static ImageSource? DefaultImage
    {
        get
        {
            if (_defaultImage != null)
                return _defaultImage;

            try
            {
                var exe = Environment.ProcessPath;
                if (string.IsNullOrEmpty(exe))
                    return null;
                ushort idx = 0;
                var hIcon = ExtractAssociatedIcon(IntPtr.Zero, exe, ref idx);
                if (hIcon == IntPtr.Zero)
                    return null;
                try
                {
                    var src = Imaging.CreateBitmapSourceFromHIcon(
                        hIcon,
                        Int32Rect.Empty,
                        BitmapSizeOptions.FromEmptyOptions());
                    src.Freeze();
                    _defaultImage = src;
                    return src;
                }
                finally
                {
                    DestroyIcon(hIcon);
                }
            }
            catch
            {
                return null;
            }
        }
    }

    public static ImageSource? LoadCustom()
    {
        if (!HasCustom)
            return null;

        try
        {
            var bytes = File.ReadAllBytes(AppPaths.AppIconFile);
            using var ms = new MemoryStream(bytes, writable: false);
            var img = new BitmapImage();
            img.BeginInit();
            img.CacheOption = BitmapCacheOption.OnLoad;
            img.StreamSource = ms;
            img.EndInit();
            img.Freeze();
            return img;
        }
        catch
        {
            return null;
        }
    }

    public static void ApplyTo(Window window)
    {
        var holder = HandlesByWindow.GetOrCreateValue(window);
        if (!holder.Hooked)
        {
            holder.Hooked = true;
            window.SourceInitialized += (_, _) => ApplyWin32Icons(window, holder);
            window.Closed += (_, _) => holder.DisposeIcons();
        }

        var custom = LoadCustom();
        window.Icon = custom;
        ApplyWin32Icons(window, holder);
    }

    private static void ApplyWin32Icons(Window window, WindowIconHandles holder)
    {
        var hwnd = new WindowInteropHelper(window).Handle;
        if (hwnd == IntPtr.Zero)
            return;

        if (!HasCustom)
        {
            SendMessage(hwnd, WmSetIcon, IconSmall, IntPtr.Zero);
            SendMessage(hwnd, WmSetIcon, IconBig, IntPtr.Zero);
            holder.DisposeIcons();
            return;
        }

        try
        {
            var pngBytes = File.ReadAllBytes(AppPaths.AppIconFile);
            var hSmall = CreateIconFromResourceEx(pngBytes, (uint)pngBytes.Length, true, 0x00030000, 32, 32, 0);
            var hBig = CreateIconFromResourceEx(pngBytes, (uint)pngBytes.Length, true, 0x00030000, 256, 256, 0);
            if (hBig == IntPtr.Zero)
                hBig = CreateIconFromResourceEx(pngBytes, (uint)pngBytes.Length, true, 0x00030000, 64, 64, 0);

            if (hSmall != IntPtr.Zero)
                SendMessage(hwnd, WmSetIcon, IconSmall, hSmall);
            if (hBig != IntPtr.Zero)
                SendMessage(hwnd, WmSetIcon, IconBig, hBig);

            holder.ReplaceIcons(hSmall, hBig);
        }
        catch
        {
            // Keep WPF window.Icon as fallback.
        }
    }

    public static string GetInfoJson()
    {
        var meta = ReadMeta();
        var originalPath = ResolveOriginalPath(meta);
        return JsonSerializer.Serialize(new
        {
            custom = HasCustom,
            path = HasCustom ? AppPaths.AppIconFile : "",
            stamp = CustomStamp,
            originalPath,
            x = meta?.X ?? 0,
            y = meta?.Y ?? 0,
            size = meta?.Size ?? 0,
            rotation = meta?.Rotation ?? 0
        }, JsonOptions);
    }

    public static string SaveCropped(string? srcPath, double x, double y, double size, int rotation = 0)
    {
        try
        {
            var meta = ReadMeta();
            var effectiveSrc = !string.IsNullOrWhiteSpace(srcPath) && File.Exists(srcPath)
                ? Path.GetFullPath(srcPath)
                : ResolveOriginalPath(meta);

            if (string.IsNullOrWhiteSpace(effectiveSrc) || !File.Exists(effectiveSrc))
                return JsonSerializer.Serialize(new { ok = false, reason = "missing" }, JsonOptions);

            var normalizedRot = ((rotation % 360) + 360) % 360;
            if (normalizedRot is not (0 or 90 or 180 or 270))
                normalizedRot = 0;

            Directory.CreateDirectory(AppPaths.RoamingRoot);

            // Persist the original image inside RoamingRoot so the user can re-adjust crop later.
            var savedOriginal = PersistOriginal(effectiveSrc);

            var bytes = File.ReadAllBytes(savedOriginal);
            using var ms = new MemoryStream(bytes, writable: false);
            BitmapSource source = BitmapFrame.Create(ms, BitmapCreateOptions.IgnoreImageCache, BitmapCacheOption.OnLoad);

            if (normalizedRot != 0)
            {
                var rotated = new TransformedBitmap(source, new RotateTransform(normalizedRot));
                rotated.Freeze();
                source = rotated;
            }

            var pw = source.PixelWidth;
            var ph = source.PixelHeight;
            if (pw <= 0 || ph <= 0)
                return JsonSerializer.Serialize(new { ok = false, reason = "invalid" }, JsonOptions);

            var cropSize = (int)Math.Round(size);
            cropSize = Math.Clamp(cropSize, 1, Math.Min(pw, ph));
            var cropX = Math.Clamp((int)Math.Round(x), 0, pw - cropSize);
            var cropY = Math.Clamp((int)Math.Round(y), 0, ph - cropSize);

            var cropped = new CroppedBitmap(source, new Int32Rect(cropX, cropY, cropSize, cropSize));
            var scale = 256.0 / cropSize;
            var scaled = new TransformedBitmap(cropped, new ScaleTransform(scale, scale));
            scaled.Freeze();

            var temp = AppPaths.AppIconFile + ".tmp";
            var encoder = new PngBitmapEncoder();
            encoder.Frames.Add(BitmapFrame.Create(scaled));
            using (var outStream = File.Create(temp))
                encoder.Save(outStream);
            File.Move(temp, AppPaths.AppIconFile, overwrite: true);

            var newMeta = new IconMeta
            {
                OriginalFile = Path.GetFileName(savedOriginal),
                X = cropX,
                Y = cropY,
                Size = cropSize,
                Rotation = normalizedRot
            };
            WriteMeta(newMeta);

            Changed?.Invoke();
            return JsonSerializer.Serialize(new
            {
                ok = true,
                custom = true,
                path = AppPaths.AppIconFile,
                stamp = CustomStamp,
                originalPath = savedOriginal,
                x = newMeta.X,
                y = newMeta.Y,
                size = newMeta.Size,
                rotation = newMeta.Rotation
            }, JsonOptions);
        }
        catch
        {
            return JsonSerializer.Serialize(new { ok = false, reason = "error" }, JsonOptions);
        }
    }

    public static string Reset()
    {
        try
        {
            if (File.Exists(AppPaths.AppIconFile))
                File.Delete(AppPaths.AppIconFile);
            if (File.Exists(AppPaths.AppIconMetaFile))
                File.Delete(AppPaths.AppIconMetaFile);
            CleanupOriginalFiles(keepPath: null);
            Changed?.Invoke();
            return JsonSerializer.Serialize(new
            {
                ok = true,
                custom = false,
                path = "",
                stamp = 0L,
                originalPath = "",
                x = 0,
                y = 0,
                size = 0,
                rotation = 0
            }, JsonOptions);
        }
        catch
        {
            return JsonSerializer.Serialize(new { ok = false }, JsonOptions);
        }
    }

    private static string PersistOriginal(string sourcePath)
    {
        var ext = Path.GetExtension(sourcePath).ToLowerInvariant();
        if (string.IsNullOrEmpty(ext) || !PathUtil.IsImage("a" + ext))
            ext = ".png";

        var dest = Path.Combine(AppPaths.RoamingRoot, "app-icon-original" + ext);
        var fullSrc = Path.GetFullPath(sourcePath);
        var fullDest = Path.GetFullPath(dest);
        if (!string.Equals(fullSrc, fullDest, StringComparison.OrdinalIgnoreCase))
        {
            var temp = fullDest + ".tmp";
            File.Copy(fullSrc, temp, overwrite: true);
            File.Move(temp, fullDest, overwrite: true);
            CleanupOriginalFiles(keepPath: fullDest);
        }
        return fullDest;
    }

    private static void CleanupOriginalFiles(string? keepPath)
    {
        try
        {
            if (!Directory.Exists(AppPaths.RoamingRoot))
                return;
            foreach (var file in Directory.EnumerateFiles(AppPaths.RoamingRoot, "app-icon-original.*"))
            {
                if (keepPath != null && string.Equals(Path.GetFullPath(file), keepPath, StringComparison.OrdinalIgnoreCase))
                    continue;
                try { File.Delete(file); } catch { }
            }
        }
        catch
        {
            // Ignore cleanup errors.
        }
    }

    private static IconMeta? ReadMeta()
    {
        try
        {
            if (!File.Exists(AppPaths.AppIconMetaFile))
                return null;
            var json = File.ReadAllText(AppPaths.AppIconMetaFile);
            return JsonSerializer.Deserialize<IconMeta>(json, JsonOptions);
        }
        catch
        {
            return null;
        }
    }

    private static void WriteMeta(IconMeta meta)
    {
        var temp = AppPaths.AppIconMetaFile + ".tmp";
        File.WriteAllText(temp, JsonSerializer.Serialize(meta, JsonOptions));
        File.Move(temp, AppPaths.AppIconMetaFile, overwrite: true);
    }

    private static string ResolveOriginalPath(IconMeta? meta)
    {
        if (meta != null && !string.IsNullOrWhiteSpace(meta.OriginalFile))
        {
            var candidate = Path.Combine(AppPaths.RoamingRoot, Path.GetFileName(meta.OriginalFile));
            if (File.Exists(candidate))
                return candidate;
        }
        try
        {
            if (Directory.Exists(AppPaths.RoamingRoot))
            {
                var found = Directory.EnumerateFiles(AppPaths.RoamingRoot, "app-icon-original.*").FirstOrDefault();
                if (!string.IsNullOrEmpty(found) && File.Exists(found))
                    return found;
            }
        }
        catch { }
        return "";
    }

    private sealed class IconMeta
    {
        public string OriginalFile { get; set; } = "";
        public double X { get; set; }
        public double Y { get; set; }
        public double Size { get; set; }
        public int Rotation { get; set; }
    }

    private sealed class WindowIconHandles
    {
        public bool Hooked { get; set; }
        private IntPtr _small;
        private IntPtr _big;

        public void ReplaceIcons(IntPtr small, IntPtr big)
        {
            var oldSmall = _small;
            var oldBig = _big;
            _small = small;
            _big = big;
            if (oldSmall != IntPtr.Zero && oldSmall != _small)
                DestroyIcon(oldSmall);
            if (oldBig != IntPtr.Zero && oldBig != _big)
                DestroyIcon(oldBig);
        }

        public void DisposeIcons()
        {
            ReplaceIcons(IntPtr.Zero, IntPtr.Zero);
        }
    }
}
