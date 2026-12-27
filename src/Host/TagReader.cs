using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace Viewer.Host;

internal static class TagReader
{
    private static readonly UTF8Encoding StrictUtf8 = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);
    private static readonly Encoding StrictGb18030;
    private static readonly Encoding StrictShiftJis;
    private static readonly Encoding FallbackGb18030;

    static TagReader()
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        StrictGb18030 = Encoding.GetEncoding(54936, EncoderFallback.ExceptionFallback, DecoderFallback.ExceptionFallback);
        StrictShiftJis = Encoding.GetEncoding(932, EncoderFallback.ExceptionFallback, DecoderFallback.ExceptionFallback);
        FallbackGb18030 = Encoding.GetEncoding(54936);
    }

    public static TrackMeta ReadMeta(string path)
    {
        var fallback = Path.GetFileNameWithoutExtension(path);
        try
        {
            using var file = TagLib.File.Create(path);
            string? title = null;
            string[] performers = [];
            string? album = null;

            if (file.GetTag(TagLib.TagTypes.RiffInfo) is TagLib.Riff.InfoTag infoTag)
            {
                title = ReadRiffField(infoTag, "INAM");
                var artist = ReadRiffField(infoTag, "IART");
                if (!string.IsNullOrWhiteSpace(artist))
                    performers = [artist];
                album = ReadRiffField(infoTag, "IPRD");
            }

            if (string.IsNullOrWhiteSpace(title))
                title = FixTagString(file, file.Tag.Title, "TIT2");
            if (string.IsNullOrWhiteSpace(title))
                title = fallback;

            if (performers.Length == 0)
            {
                performers = FixTagArray(file, file.Tag.Performers, "TPE1");
            }
            if (performers.Length == 0)
            {
                performers = FixTagArray(file, file.Tag.AlbumArtists, "TPE2");
            }

            if (string.IsNullOrWhiteSpace(album))
                album = FixTagString(file, file.Tag.Album, "TALB") ?? "";

            double? duration = null;
            try
            {
                if (file.Properties != null && file.Properties.Duration > TimeSpan.Zero)
                    duration = file.Properties.Duration.TotalMilliseconds;
            }
            catch
            {
                duration = null;
            }

            return new TrackMeta(
                title,
                performers.Length == 0 ? "" : string.Join(" / ", performers),
                album,
                duration);
        }
        catch
        {
            return new TrackMeta(fallback, "", "", null);
        }
    }

    private static string? ReadRiffField(TagLib.Riff.InfoTag infoTag, string id)
    {
        try
        {
            var vectors = infoTag.GetValues(id);
            if (vectors == null || vectors.Count == 0)
                return null;
            var parts = new List<string>();
            foreach (var vector in vectors)
            {
                var raw = vector.Data;
                if (raw == null || raw.Length == 0)
                    continue;
                var end = raw.Length;
                while (end > 0 && raw[end - 1] == 0)
                    end--;
                if (end <= 0)
                    continue;
                var decoded = DecodeLegacyBytes(raw.AsSpan(0, end)).Trim();
                if (decoded.Length > 0)
                    parts.Add(decoded);
            }
            return parts.Count == 0 ? null : string.Join(" / ", parts);
        }
        catch
        {
            return null;
        }
    }

    private static string? FixTagString(TagLib.File file, string? value, string id3FrameId)
    {
        var trimmed = value?.Trim();
        if (string.IsNullOrWhiteSpace(trimmed))
            return null;
        if (NeedsLegacyFix(file, trimmed, id3FrameId))
            return ReinterpretLatin1(trimmed);
        return trimmed;
    }

    private static string[] FixTagArray(TagLib.File file, string[]? values, string id3FrameId)
    {
        if (values == null || values.Length == 0)
            return [];
        var list = new List<string>(values.Length);
        foreach (var raw in values)
        {
            var fixedValue = FixTagString(file, raw, id3FrameId);
            if (!string.IsNullOrWhiteSpace(fixedValue))
                list.Add(fixedValue);
        }
        return list.ToArray();
    }

    private static bool NeedsLegacyFix(TagLib.File file, string text, string id3FrameId)
    {
        var hasHighLatin1 = false;
        foreach (var ch in text)
        {
            if (ch > 0xFF)
                return false;
            if (ch >= 0x80)
                hasHighLatin1 = true;
        }
        if (!hasHighLatin1)
            return false;

        if (file.GetTag(TagLib.TagTypes.Id3v2) is TagLib.Id3v2.Tag id3v2)
        {
            foreach (var frame in id3v2.GetFrames<TagLib.Id3v2.TextInformationFrame>(id3FrameId))
            {
                if (frame.TextEncoding == TagLib.StringType.Latin1)
                    return true;
            }
            return false;
        }

        return file.GetTag(TagLib.TagTypes.Id3v1) != null;
    }

    private static string ReinterpretLatin1(string text)
    {
        var bytes = new byte[text.Length];
        for (var i = 0; i < text.Length; i++)
            bytes[i] = (byte)text[i];
        return DecodeLegacyBytes(bytes).Trim();
    }

    internal static string DecodeLegacyBytes(ReadOnlySpan<byte> bytes)
    {
        if (bytes.Length == 0)
            return "";
        if (bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF)
            return Encoding.UTF8.GetString(bytes[3..]);
        if (bytes.Length >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE)
            return Encoding.Unicode.GetString(bytes[2..]);
        if (bytes.Length >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF)
            return Encoding.BigEndianUnicode.GetString(bytes[2..]);

        try
        {
            return StrictUtf8.GetString(bytes);
        }
        catch (DecoderFallbackException)
        {
            // Fall through to CJK legacy codepage detection.
        }

        string? gb = null;
        string? sjis = null;
        try { gb = StrictGb18030.GetString(bytes); } catch (DecoderFallbackException) { }
        try { sjis = StrictShiftJis.GetString(bytes); } catch (DecoderFallbackException) { }

        if (gb != null && sjis == null)
            return gb;
        if (sjis != null && gb == null)
            return sjis;
        if (gb != null && sjis != null)
            return ScoreCjkText(gb) >= ScoreCjkText(sjis) ? gb : sjis;

        return FallbackGb18030.GetString(bytes);
    }

    private static int ScoreCjkText(string text)
    {
        var score = 0;
        foreach (var ch in text)
        {
            if (ch == '\uFFFD')
                score -= 20;
            else if (ch >= 0x3040 && ch <= 0x30FF) // Hiragana & Katakana
                score += 4;
            else if (ch >= 0x4E00 && ch <= 0x9FFF) // Common CJK Unified Ideographs
                score += 2;
            else if (ch >= 0x3000 && ch <= 0x303F) // CJK punctuation
                score += 2;
            else if (ch >= 0xFF01 && ch <= 0xFF60) // Fullwidth ASCII/punctuation
                score += 2;
            else if (ch >= 0xFF61 && ch <= 0xFF9F) // Halfwidth katakana (common mojibake artifact)
                score -= 4;
            else if (ch < 0x20 && ch != '\r' && ch != '\n' && ch != '\t')
                score -= 10;
            else if (ch >= 0x20 && ch <= 0x7E)
                score += 1;
            else
                score -= 2;
        }
        return score;
    }

    public static string ReadSidecarLyrics(string audioPath)
    {
        if (string.IsNullOrWhiteSpace(audioPath))
            return "";
        var lrc = Path.ChangeExtension(audioPath, ".lrc");
        if (File.Exists(lrc))
        {
            try
            {
                return ReadText(lrc);
            }
            catch
            {
                return "";
            }
        }
        var srt = Path.ChangeExtension(audioPath, ".srt");
        if (File.Exists(srt))
        {
            try
            {
                return ReadText(srt);
            }
            catch
            {
                return "";
            }
        }
        return "";
    }

    public static string ReadEmbeddedLyrics(string audioPath)
    {
        if (string.IsNullOrWhiteSpace(audioPath) || !File.Exists(audioPath))
            return "";
        try
        {
            using var file = TagLib.File.Create(audioPath);
            if (file.GetTag(TagLib.TagTypes.Id3v2) is TagLib.Id3v2.Tag id3)
            {
                var synced = ReadSyncedLyrics(id3);
                if (!string.IsNullOrWhiteSpace(synced))
                    return synced;

                foreach (var frame in id3.GetFrames<TagLib.Id3v2.UnsynchronisedLyricsFrame>())
                {
                    if (!string.IsNullOrWhiteSpace(frame.Text))
                        return frame.Text;
                }
            }

            return string.IsNullOrWhiteSpace(file.Tag.Lyrics) ? "" : file.Tag.Lyrics;
        }
        catch
        {
            return "";
        }
    }

    public static string GetCoverSource(string audioPath)
    {
        if (string.IsNullOrWhiteSpace(audioPath) || !File.Exists(audioPath))
            return "";

        var embedded = TryExtractEmbeddedCover(audioPath);
        if (embedded.Length > 0)
            return embedded;

        var directory = Path.GetDirectoryName(audioPath);
        if (string.IsNullOrEmpty(directory))
            return "";

        var stem = Path.GetFileNameWithoutExtension(audioPath);
        var named = FindExisting(directory, stem, PathUtil.CoverExtensions);
        if (named != null)
            return named;

        foreach (var name in new[] { "cover", "folder", "front" })
        {
            var found = FindExisting(directory, name, PathUtil.CoverExtensions);
            if (found != null)
                return found;
        }

        return "";
    }

    public static void CleanupOldCovers()
    {
        var directory = CoverDirectory();
        if (!Directory.Exists(directory))
            return;
        var cutoff = DateTime.UtcNow.AddDays(-7);
        foreach (var file in Directory.EnumerateFiles(directory))
        {
            try
            {
                if (File.GetLastWriteTimeUtc(file) < cutoff)
                    File.Delete(file);
            }
            catch
            {
                // A cover that is still open can stay until the next launch.
            }
        }
    }

    public static (int Count, long Bytes) GetCoverCacheStats()
    {
        var directory = CoverDirectory();
        if (!Directory.Exists(directory))
            return (0, 0);

        int count = 0;
        long bytes = 0;
        try
        {
            foreach (var file in Directory.EnumerateFiles(directory))
            {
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

    public static (int DeletedCount, long FreedBytes, int RemainingCount, long RemainingBytes) ClearCoverCache()
    {
        var directory = CoverDirectory();
        if (!Directory.Exists(directory))
            return (0, 0, 0, 0);

        int deletedCount = 0;
        long freedBytes = 0;
        int remainingCount = 0;
        long remainingBytes = 0;

        try
        {
            foreach (var file in Directory.EnumerateFiles(directory))
            {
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

    private static string TryExtractEmbeddedCover(string audioPath)
    {
        try
        {
            using var file = TagLib.File.Create(audioPath);
            var pictures = file.Tag.Pictures;
            if (pictures == null || pictures.Length == 0)
                return "";

            var picture = pictures.FirstOrDefault(item => item.Type == TagLib.PictureType.FrontCover)
                ?? pictures.FirstOrDefault(item => item.Data?.Data is { Length: > 0 });
            var data = picture?.Data?.Data;
            if (data == null || data.Length == 0)
                return "";

            var info = new FileInfo(audioPath);
            var key = audioPath + "|" + info.Length + "|" + info.LastWriteTimeUtc.Ticks;
            var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key)))[..32].ToLowerInvariant();
            var target = Path.Combine(CoverDirectory(), hash + ExtensionFor(picture!));
            Directory.CreateDirectory(CoverDirectory());
            if (!File.Exists(target))
            {
                var temp = target + ".tmp";
                File.WriteAllBytes(temp, data);
                File.Move(temp, target, overwrite: true);
            }
            else
            {
                File.SetLastWriteTimeUtc(target, DateTime.UtcNow);
            }

            return target;
        }
        catch
        {
            return "";
        }
    }

    private static string ReadSyncedLyrics(TagLib.Id3v2.Tag id3)
    {
        var frames = id3.GetFrames<TagLib.Id3v2.SynchronisedLyricsFrame>()
            .Where(frame => frame.Text is { Length: > 0 })
            .Where(frame => frame.Type is TagLib.Id3v2.SynchedTextType.Lyrics
                or TagLib.Id3v2.SynchedTextType.Other
                or TagLib.Id3v2.SynchedTextType.TextTranscription)
            .ToList();
        if (frames.Count == 0)
            return "";

        var builder = new StringBuilder();
        foreach (var frame in frames)
        {
            foreach (var line in frame.Text)
            {
                var text = (line.Text ?? "").Replace("\r\n", " ").Replace('\r', ' ').Replace('\n', ' ').Trim();
                if (text.Length == 0)
                    continue;
                var milliseconds = frame.Format == TagLib.Id3v2.TimestampFormat.AbsoluteMpegFrames
                    ? line.Time * (1152.0 / 44100.0) * 1000.0
                    : line.Time;
                if (milliseconds < 0)
                    milliseconds = 0;
                builder.Append('[').Append(FormatStamp(TimeSpan.FromMilliseconds(milliseconds))).Append(']').Append(text).Append('\n');
            }
        }

        return builder.ToString().Trim();
    }

    private static string FormatStamp(TimeSpan time)
    {
        var totalSeconds = Math.Max(0, time.TotalSeconds);
        var minutes = (int)(totalSeconds / 60);
        var seconds = totalSeconds - minutes * 60;
        return string.Format(CultureInfo.InvariantCulture, "{0:00}:{1:00.00}", minutes, seconds);
    }

    private static string ExtensionFor(TagLib.IPicture picture)
    {
        var mime = picture.MimeType?.ToLowerInvariant() ?? "";
        if (mime.Contains("png")) return ".png";
        if (mime.Contains("webp")) return ".webp";
        if (mime.Contains("gif")) return ".gif";
        if (mime.Contains("bmp")) return ".bmp";

        var data = picture.Data?.Data;
        if (data is { Length: >= 12 })
        {
            if (data[0] == 0x89 && data[1] == 0x50) return ".png";
            if (data[0] == 0xFF && data[1] == 0xD8) return ".jpg";
            if (data[0] == 0x47 && data[1] == 0x49) return ".gif";
            if (data[0] == 0x52 && data[1] == 0x49 && data[8] == 0x57) return ".webp";
        }

        return ".jpg";
    }

    private static string? FindExisting(string directory, string stem, IEnumerable<string> extensions)
    {
        foreach (var extension in extensions)
        {
            var candidate = Path.Combine(directory, stem + extension);
            if (File.Exists(candidate))
                return candidate;
        }

        return null;
    }

    private static string CoverDirectory() =>
        Path.Combine(Path.GetTempPath(), "Viewer", "covers");

    private static string ReadText(string path) =>
        DecodeLegacyBytes(File.ReadAllBytes(path));
}

internal readonly record struct TrackMeta(string Title, string Artist, string Album, double? DurationMs);
