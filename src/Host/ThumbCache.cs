using System.Collections.Concurrent;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

namespace Viewer.Host;

/// <summary>
/// Grid thumbnails are decoded off the UI thread to a long edge of 480px and cached as JPEG.
/// Supports images (WIC/WPF), videos (Windows Shell IShellItemImageFactory), audio embedded
/// covers (TagLib), and folders (representative media selection modeled after Windows Explorer).
/// WPF imaging and Shell COM run on a dedicated STA background thread.
/// </summary>
internal static class ThumbCache
{
    public const int Edge = 480;
    private const int MaxAgeDays = 7;
    private const long MaxCacheBytes = 100L * 1024 * 1024;
    private const long TargetCacheBytes = 80L * 1024 * 1024;
    private const int CleanupWriteThreshold = 500;
    private static readonly TimeSpan StaleTempAge = TimeSpan.FromHours(1);
    private static readonly TimeSpan TouchInterval = TimeSpan.FromHours(24);

    private const uint SiigbfBiggerSizeOk = 0x01;
    private const uint SiigbfThumbnailOnly = 0x08;
    private static readonly Guid IidShellItemImageFactory = new("bcc18b79-ba16-442f-80c4-8a59c30c463b");
    private static readonly string[] CoverStemNames = ["folder", "cover", "front", "poster", "thumb", "thumbnail"];

    private static readonly string DirectoryPath = AppPaths.ThumbsDir;

    private static readonly BlockingCollection<Job> Queue = new();
    private static readonly ConcurrentDictionary<string, Job> Pending = new(StringComparer.OrdinalIgnoreCase);
    private static readonly ConcurrentDictionary<string, byte> NoThumbCache = new(StringComparer.OrdinalIgnoreCase);
    private static int _cleanupRunning;
    private static int _writesSinceCleanup;

    [ComImport]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    [Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b")]
    private interface IShellItemImageFactory
    {
        [PreserveSig]
        int GetImage(SIZE size, uint flags, out IntPtr phbm);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SIZE
    {
        public int cx;
        public int cy;
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = true)]
    private static extern int SHCreateItemFromParsingName(
        string pszPath,
        IntPtr pbc,
        ref Guid riid,
        [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory ppv);

    [DllImport("gdi32.dll")]
    private static extern bool DeleteObject(IntPtr hObject);

    static ThumbCache()
    {
        var thread = new Thread(Run)
        {
            IsBackground = true,
            Name = "Viewer thumbs"
        };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
    }

    public static void Cleanup()
    {
        if (!Directory.Exists(DirectoryPath))
            return;
        if (Interlocked.CompareExchange(ref _cleanupRunning, 1, 0) != 0)
            return;

        try
        {
            var now = DateTime.UtcNow;
            var tempCutoff = now - StaleTempAge;
            foreach (var tempFile in Directory.EnumerateFiles(DirectoryPath, "*.tmp"))
            {
                try
                {
                    if (File.GetLastWriteTimeUtc(tempFile) < tempCutoff)
                        File.Delete(tempFile);
                }
                catch
                {
                    // Ignore files currently being written.
                }
            }

            var ageCutoff = now.AddDays(-MaxAgeDays);
            var survivors = new List<(string Path, long Length, DateTime LastWriteUtc)>();
            long totalBytes = 0;

            foreach (var file in Directory.EnumerateFiles(DirectoryPath, "*.jpg"))
            {
                try
                {
                    var info = new FileInfo(file);
                    if (!info.Exists)
                        continue;

                    if (info.LastWriteTimeUtc < ageCutoff)
                    {
                        File.Delete(file);
                        continue;
                    }

                    survivors.Add((file, info.Length, info.LastWriteTimeUtc));
                    totalBytes += info.Length;
                }
                catch
                {
                    // A thumb still being written can stay until the next cleanup.
                }
            }

            if (totalBytes > MaxCacheBytes && survivors.Count > 0)
            {
                survivors.Sort((a, b) => a.LastWriteUtc.CompareTo(b.LastWriteUtc));
                foreach (var entry in survivors)
                {
                    if (totalBytes <= TargetCacheBytes)
                        break;
                    try
                    {
                        File.Delete(entry.Path);
                        totalBytes -= entry.Length;
                    }
                    catch
                    {
                        // Skip busy files.
                    }
                }
            }
        }
        catch
        {
            // Ignore top-level enumeration errors.
        }
        finally
        {
            Volatile.Write(ref _cleanupRunning, 0);
        }
    }

    public static (int Count, long Bytes) GetStats()
    {
        if (!Directory.Exists(DirectoryPath))
            return (0, 0);

        int count = 0;
        long bytes = 0;
        try
        {
            foreach (var file in Directory.EnumerateFiles(DirectoryPath))
            {
                if (!file.EndsWith(".jpg", StringComparison.OrdinalIgnoreCase) &&
                    !file.EndsWith(".tmp", StringComparison.OrdinalIgnoreCase))
                    continue;
                try
                {
                    var info = new FileInfo(file);
                    if (info.Exists)
                    {
                        count++;
                        bytes += info.Length;
                    }
                }
                catch
                {
                    // Skip unreadable entry.
                }
            }
        }
        catch
        {
            // Ignore directory read errors.
        }

        return (count, bytes);
    }

    public static (int DeletedCount, long FreedBytes, int RemainingCount, long RemainingBytes) ClearAll()
    {
        NoThumbCache.Clear();
        Interlocked.Exchange(ref _writesSinceCleanup, 0);

        if (!Directory.Exists(DirectoryPath))
            return (0, 0, 0, 0);

        int deletedCount = 0;
        long freedBytes = 0;
        int remainingCount = 0;
        long remainingBytes = 0;

        try
        {
            foreach (var file in Directory.EnumerateFiles(DirectoryPath))
            {
                if (!file.EndsWith(".jpg", StringComparison.OrdinalIgnoreCase) &&
                    !file.EndsWith(".tmp", StringComparison.OrdinalIgnoreCase))
                    continue;
                long length = 0;
                try
                {
                    var info = new FileInfo(file);
                    if (!info.Exists)
                        continue;
                    length = info.Length;
                    File.Delete(file);
                    deletedCount++;
                    freedBytes += length;
                }
                catch
                {
                    remainingCount++;
                    remainingBytes += length;
                }
            }
        }
        catch
        {
            // Ignore directory enumeration errors.
        }

        return (deletedCount, freedBytes, remainingCount, remainingBytes);
    }

    public static byte[]? Get(string path, int edge)
    {
        edge = Math.Clamp(edge, 64, 1024);

        if (Directory.Exists(path))
        {
            var rep = ResolveFolderRepresentative(path);
            if (string.IsNullOrEmpty(rep))
                return null;
            return GetFileThumb(rep, edge);
        }

        if (!File.Exists(path))
            return null;

        return GetFileThumb(path, edge);
    }

    private static byte[]? GetFileThumb(string path, int edge)
    {
        var cacheFile = CacheFile(path, edge);
        if (File.Exists(cacheFile))
        {
            TouchIfStale(cacheFile);
            return File.ReadAllBytes(cacheFile);
        }
        if (NoThumbCache.ContainsKey(cacheFile))
            return null;

        var job = Pending.GetOrAdd(cacheFile, _ => new Job(path, edge, cacheFile));
        if (Interlocked.Exchange(ref job.Queued, 1) == 0)
            Queue.Add(job);

        try
        {
            return job.Done.Task.GetAwaiter().GetResult();
        }
        finally
        {
            Pending.TryRemove(cacheFile, out _);
        }
    }

    private static string? ResolveFolderRepresentative(string folderPath)
    {
        var budget = 24;
        return FindRepresentativeInDir(folderPath, depth: 0, maxDepth: 2, ref budget);
    }

    private static string? FindRepresentativeInDir(string dir, int depth, int maxDepth, ref int budget)
    {
        if (budget <= 0)
            return null;
        budget--;

        var images = new List<string>();
        var videos = new List<string>();
        var audios = new List<string>();
        try
        {
            foreach (var file in Directory.EnumerateFiles(dir))
            {
                try
                {
                    if (PathUtil.IsImage(file))
                        images.Add(file);
                    else if (PathUtil.IsVideo(file))
                        videos.Add(file);
                    else if (depth == 0 && PathUtil.IsAudio(file))
                        audios.Add(file);
                }
                catch
                {
                    // Skip unreadable entry.
                }
            }
        }
        catch
        {
            return null;
        }

        if (images.Count > 0)
        {
            // 1. Prefer explicit folder/cover image names (like Windows folder.jpg / cover.jpg)
            foreach (var stem in CoverStemNames)
            {
                var explicitCover = images.FirstOrDefault(f =>
                    string.Equals(Path.GetFileNameWithoutExtension(f), stem, StringComparison.OrdinalIgnoreCase));
                if (explicitCover != null)
                    return explicitCover;
            }

            // 2. Otherwise pick the first image in natural order
            images.Sort((a, b) => PathUtil.NaturalCompare(Path.GetFileName(a), Path.GetFileName(b)));
            return images[0];
        }

        if (videos.Count > 0)
        {
            videos.Sort((a, b) => PathUtil.NaturalCompare(Path.GetFileName(a), Path.GetFileName(b)));
            return videos[0];
        }

        if (depth == 0 && audios.Count > 0)
        {
            audios.Sort((a, b) => PathUtil.NaturalCompare(Path.GetFileName(a), Path.GetFileName(b)));
            var checkLimit = Math.Min(3, audios.Count);
            for (var i = 0; i < checkLimit; i++)
            {
                if (HasEmbeddedCover(audios[i]))
                    return audios[i];
            }
        }

        if (depth >= maxDepth || budget <= 0)
            return null;

        List<string> subdirs;
        try
        {
            subdirs = Directory.EnumerateDirectories(dir).ToList();
        }
        catch
        {
            return null;
        }

        subdirs.Sort((a, b) => PathUtil.NaturalCompare(Path.GetFileName(a), Path.GetFileName(b)));
        foreach (var sub in subdirs)
        {
            if (budget <= 0)
                break;
            try
            {
                var info = new DirectoryInfo(sub);
                if ((info.Attributes & FileAttributes.ReparsePoint) != 0)
                    continue;
                if (info.Name.EndsWith(".note", StringComparison.OrdinalIgnoreCase))
                    continue;
            }
            catch
            {
                continue;
            }

            var found = FindRepresentativeInDir(sub, depth + 1, maxDepth, ref budget);
            if (found != null)
                return found;
        }

        return null;
    }

    private static bool HasEmbeddedCover(string audioPath)
    {
        try
        {
            using var file = TagLib.File.Create(audioPath);
            var pics = file.Tag?.Pictures;
            return pics != null && pics.Any(p => p?.Data?.Data is { Length: > 0 });
        }
        catch
        {
            return false;
        }
    }

    private static void Run()
    {
        _ = Dispatcher.CurrentDispatcher;
        foreach (var job in Queue.GetConsumingEnumerable())
        {
            try
            {
                if (File.Exists(job.CacheFile))
                {
                    job.Done.TrySetResult(File.ReadAllBytes(job.CacheFile));
                    continue;
                }

                var bytes = Encode(job.Path, job.Edge);
                if (bytes == null || bytes.Length == 0)
                {
                    NoThumbCache[job.CacheFile] = 1;
                    job.Done.TrySetResult(null);
                    continue;
                }

                WriteAtomic(job.CacheFile, bytes);
                job.Done.TrySetResult(bytes);
            }
            catch (Exception ex)
            {
                job.Done.TrySetException(ex);
            }
        }
    }

    private static byte[]? Encode(string path, int edge)
    {
        if (PathUtil.IsImage(path))
            return EncodeImage(path, edge);
        if (PathUtil.IsVideo(path))
            return EncodeVideoShellThumb(path, edge);
        if (PathUtil.IsAudio(path))
            return EncodeAudioEmbeddedCover(path, edge);
        return null;
    }

    private static byte[] EncodeImage(string path, int edge)
    {
        int width;
        int height;
        var swap = false;
        using (var probe = Open(path))
        {
            var decoder = BitmapDecoder.Create(
                probe,
                BitmapCreateOptions.DelayCreation | BitmapCreateOptions.IgnoreColorProfile,
                BitmapCacheOption.None);
            var frame = decoder.Frames[0];
            width = frame.PixelWidth;
            height = frame.PixelHeight;
            swap = OrientationSwapsAxes(frame.Metadata as BitmapMetadata);
        }

        if (swap)
            (width, height) = (height, width);

        using var stream = Open(path);
        return EncodeStreamToJpeg(stream, width, height, edge);
    }

    private static byte[]? EncodeAudioEmbeddedCover(string path, int edge)
    {
        try
        {
            using var file = TagLib.File.Create(path);
            var pics = file.Tag?.Pictures;
            if (pics == null || pics.Length == 0)
                return null;
            var pic = pics.FirstOrDefault(p => p?.Type == TagLib.PictureType.FrontCover && p.Data?.Data is { Length: > 0 })
                ?? pics.FirstOrDefault(p => p?.Data?.Data is { Length: > 0 });
            var data = pic?.Data?.Data;
            if (data == null || data.Length == 0)
                return null;

            int width;
            int height;
            using (var probe = new MemoryStream(data, writable: false))
            {
                var decoder = BitmapDecoder.Create(
                    probe,
                    BitmapCreateOptions.DelayCreation | BitmapCreateOptions.IgnoreColorProfile,
                    BitmapCacheOption.None);
                var frame = decoder.Frames[0];
                width = frame.PixelWidth;
                height = frame.PixelHeight;
            }

            using var stream = new MemoryStream(data, writable: false);
            return EncodeStreamToJpeg(stream, width, height, edge);
        }
        catch
        {
            return null;
        }
    }

    private static byte[]? EncodeVideoShellThumb(string path, int edge)
    {
        IShellItemImageFactory? factory = null;
        var hBitmap = IntPtr.Zero;
        try
        {
            var iid = IidShellItemImageFactory;
            var hr = SHCreateItemFromParsingName(path, IntPtr.Zero, ref iid, out factory);
            if (hr != 0 || factory == null)
                return null;

            hr = factory.GetImage(new SIZE { cx = edge, cy = edge }, SiigbfThumbnailOnly | SiigbfBiggerSizeOk, out hBitmap);
            if (hr != 0 || hBitmap == IntPtr.Zero)
                return null;

            var source = Imaging.CreateBitmapSourceFromHBitmap(
                hBitmap,
                IntPtr.Zero,
                Int32Rect.Empty,
                BitmapSizeOptions.FromEmptyOptions());
            source.Freeze();

            var encoder = new JpegBitmapEncoder { QualityLevel = 75 };
            encoder.Frames.Add(BitmapFrame.Create(source));
            using var memory = new MemoryStream();
            encoder.Save(memory);
            return memory.ToArray();
        }
        catch
        {
            return null;
        }
        finally
        {
            if (hBitmap != IntPtr.Zero)
                DeleteObject(hBitmap);
            if (factory != null)
                Marshal.ReleaseComObject(factory);
        }
    }

    private static byte[] EncodeStreamToJpeg(Stream stream, int width, int height, int edge)
    {
        var bitmap = new BitmapImage();
        bitmap.BeginInit();
        bitmap.CacheOption = BitmapCacheOption.OnLoad;
        bitmap.CreateOptions = BitmapCreateOptions.IgnoreColorProfile;
        bitmap.StreamSource = stream;
        if (width >= height)
        {
            if (width > edge)
                bitmap.DecodePixelWidth = edge;
        }
        else if (height > edge)
        {
            bitmap.DecodePixelHeight = edge;
        }

        bitmap.EndInit();
        bitmap.Freeze();

        var encoder = new JpegBitmapEncoder { QualityLevel = 75 };
        encoder.Frames.Add(BitmapFrame.Create(bitmap));
        using var memory = new MemoryStream();
        encoder.Save(memory);
        return memory.ToArray();
    }

    private static bool OrientationSwapsAxes(BitmapMetadata? metadata)
    {
        if (metadata == null)
            return false;
        try
        {
            if (!metadata.ContainsQuery("System.Photo.Orientation"))
                return false;
            var value = Convert.ToInt32(metadata.GetQuery("System.Photo.Orientation"));
            return value is 5 or 6 or 7 or 8;
        }
        catch
        {
            return false;
        }
    }

    private static FileStream Open(string path) =>
        new(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);

    private static string CacheFile(string path, int edge)
    {
        var info = new FileInfo(path);
        var key = path + "|" + info.Length + "|" + info.LastWriteTimeUtc.Ticks + "|" + edge;
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key)))[..32].ToLowerInvariant();
        return Path.Combine(DirectoryPath, hash + ".jpg");
    }

    private static void TouchIfStale(string cacheFile)
    {
        try
        {
            var now = DateTime.UtcNow;
            if (now - File.GetLastWriteTimeUtc(cacheFile) > TouchInterval)
                File.SetLastWriteTimeUtc(cacheFile, now);
        }
        catch
        {
            // Best-effort LRU timestamp update.
        }
    }

    private static void WriteAtomic(string target, byte[] bytes)
    {
        Directory.CreateDirectory(DirectoryPath);
        var temp = target + "." + Guid.NewGuid().ToString("n") + ".tmp";
        File.WriteAllBytes(temp, bytes);
        File.Move(temp, target, overwrite: true);

        if (Interlocked.Increment(ref _writesSinceCleanup) >= CleanupWriteThreshold)
        {
            Interlocked.Exchange(ref _writesSinceCleanup, 0);
            _ = Task.Run(Cleanup);
        }
    }

    private sealed class Job
    {
        public Job(string path, int edge, string cacheFile)
        {
            Path = path;
            Edge = edge;
            CacheFile = cacheFile;
        }

        public string Path { get; }
        public int Edge { get; }
        public string CacheFile { get; }
        public int Queued;
        public TaskCompletionSource<byte[]?> Done { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    }
}
