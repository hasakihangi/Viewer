using System.Collections.Concurrent;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

namespace Viwer.Host;

/// <summary>
/// Grid thumbnails are decoded off the UI thread to a long edge of 480px and cached as JPEG.
/// WPF imaging has to run on an STA thread, so one background thread owns every encode.
/// </summary>
internal static class ThumbCache
{
    public const int Edge = 480;

    private static readonly string DirectoryPath = AppPaths.ThumbsDir;

    private static readonly BlockingCollection<Job> Queue = new();
    private static readonly ConcurrentDictionary<string, Job> Pending = new(StringComparer.OrdinalIgnoreCase);

    static ThumbCache()
    {
        var thread = new Thread(Run)
        {
            IsBackground = true,
            Name = "Viwer thumbs"
        };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
    }

    public static void Cleanup()
    {
        if (!Directory.Exists(DirectoryPath))
            return;
        var cutoff = DateTime.UtcNow.AddDays(-30);
        foreach (var file in Directory.EnumerateFiles(DirectoryPath, "*.jpg"))
        {
            try
            {
                if (File.GetLastWriteTimeUtc(file) < cutoff)
                    File.Delete(file);
            }
            catch
            {
                // A thumb still being written can stay until the next launch.
            }
        }
    }

    public static byte[] Get(string path, int edge)
    {
        edge = Math.Clamp(edge, 64, 1024);
        var cacheFile = CacheFile(path, edge);
        if (File.Exists(cacheFile))
            return File.ReadAllBytes(cacheFile);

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
                WriteAtomic(job.CacheFile, bytes);
                job.Done.TrySetResult(bytes);
            }
            catch (Exception ex)
            {
                job.Done.TrySetException(ex);
            }
        }
    }

    private static byte[] Encode(string path, int edge)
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

    private static void WriteAtomic(string target, byte[] bytes)
    {
        Directory.CreateDirectory(DirectoryPath);
        var temp = target + "." + Guid.NewGuid().ToString("n") + ".tmp";
        File.WriteAllBytes(temp, bytes);
        File.Move(temp, target, overwrite: true);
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
        public TaskCompletionSource<byte[]> Done { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    }
}
