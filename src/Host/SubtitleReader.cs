using System.Buffers.Binary;
using System.Text;
using System.Text.RegularExpressions;

namespace Viewer.Host;

internal sealed class SubtitleTrack
{
    public string Key { get; set; } = "";
    public string Label { get; set; } = "";
    public string Language { get; set; } = "";
    public string Source { get; set; } = "";
    public bool Chinese { get; set; }
    public List<SubtitleCue> Cues { get; set; } = [];
}

internal sealed class SubtitleCue
{
    public int StartMs { get; set; }
    public int EndMs { get; set; }
    public string Text { get; set; } = "";
}

internal static class SubtitleReader
{
    private const long MaxMoovBytes = 32L * 1024 * 1024;
    private const int MaxSampleBytes = 256 * 1024;
    private const int MaxCueBytes = 8 * 1024 * 1024;
    private const int MaxSidecarBytes = 2 * 1024 * 1024;

    private static readonly UTF8Encoding StrictUtf8 = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);
    private static readonly Regex AssOverride = new(@"\{[^}]*\}", RegexOptions.Compiled);
    private static readonly Regex SimpleTag = new(@"<[^>]+>", RegexOptions.Compiled);

    public static List<SubtitleTrack> Read(string videoPath)
    {
        var tracks = new List<SubtitleTrack>();
        var ext = Path.GetExtension(videoPath);
        if (ext.Equals(".mp4", StringComparison.OrdinalIgnoreCase)
            || ext.Equals(".m4v", StringComparison.OrdinalIgnoreCase)
            || ext.Equals(".mov", StringComparison.OrdinalIgnoreCase))
        {
            try
            {
                tracks.AddRange(ReadEmbedded(videoPath));
            }
            catch
            {
                // A broken moov still leaves sidecar files usable.
            }
        }

        AddSidecar(tracks, videoPath, ".srt", "srt");
        AddSidecar(tracks, videoPath, ".ass", "ass");
        return tracks;
    }

    private static void AddSidecar(List<SubtitleTrack> tracks, string videoPath, string extension, string source)
    {
        var path = Path.ChangeExtension(videoPath, extension);
        if (!File.Exists(path))
            return;
        var info = new FileInfo(path);
        if (info.Length <= 0 || info.Length > MaxSidecarBytes)
            return;

        string text;
        try
        {
            text = DecodeText(File.ReadAllBytes(path));
        }
        catch
        {
            return;
        }

        var cues = source == "ass" ? ParseAss(text) : ParseSrt(text);
        if (cues.Count == 0)
            return;

        var name = Path.GetFileName(path);
        tracks.Add(new SubtitleTrack
        {
            Key = source,
            Label = Localizer.T("media.externalSubPrefix", ("name", name)),
            Language = "",
            Source = source,
            Chinese = false,
            Cues = cues
        });
    }

    private static List<SubtitleTrack> ReadEmbedded(string path)
    {
        using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
        if (!TryReadMoov(stream, out var moov))
            return [];

        var tracks = new List<SubtitleTrack>();
        foreach (var trak in Children(moov, 0, moov.Length).Where(box => box.Type == "trak"))
        {
            var track = ReadTrak(stream, moov, trak);
            if (track != null && track.Cues.Count > 0)
            {
                track.Key = "e" + tracks.Count.ToString();
                if (string.IsNullOrWhiteSpace(track.Label))
                    track.Label = string.IsNullOrWhiteSpace(track.Language) ? Localizer.T("media.embeddedSubPrefix", ("n", tracks.Count + 1)) : track.Language;
                track.Chinese = IsChinese(track.Language, track.Label);
                tracks.Add(track);
            }
        }

        return tracks;
    }

    private static SubtitleTrack? ReadTrak(FileStream stream, byte[] moov, Box trak)
    {
        var mdia = FindChild(moov, trak, "mdia");
        if (mdia == null)
            return null;
        var mdhd = FindChild(moov, mdia.Value, "mdhd");
        var minf = FindChild(moov, mdia.Value, "minf");
        if (mdhd == null || minf == null)
            return null;
        var stbl = FindChild(moov, minf.Value, "stbl");
        if (stbl == null)
            return null;
        var stsd = FindChild(moov, stbl.Value, "stsd");
        if (stsd == null)
            return null;

        var coding = SampleCoding(moov, stsd.Value);
        if (coding is not ("tx3g" or "text" or "wvtt"))
            return null;

        if (!TryTimescale(moov, mdhd.Value, out var timescale, out var language))
            return null;

        var name = TrackName(moov, trak, mdia.Value);
        var samples = ReadSamples(stream, moov, stbl.Value, coding);
        if (samples.Count == 0)
            return null;

        var cues = new List<SubtitleCue>(samples.Count);
        foreach (var sample in samples)
        {
            if (sample.End <= sample.Start || string.IsNullOrWhiteSpace(sample.Text))
                continue;
            cues.Add(new SubtitleCue
            {
                StartMs = ToMs(sample.Start, timescale),
                EndMs = ToMs(sample.End, timescale),
                Text = sample.Text.Trim()
            });
        }

        return new SubtitleTrack
        {
            Label = name,
            Language = language,
            Source = "embedded",
            Cues = cues
        };
    }

    private static List<TimedSample> ReadSamples(FileStream stream, byte[] moov, Box stbl, string coding)
    {
        var stts = FindChild(moov, stbl, "stts");
        var stsc = FindChild(moov, stbl, "stsc");
        var stsz = FindChild(moov, stbl, "stsz");
        var stco = FindChild(moov, stbl, "stco") ?? FindChild(moov, stbl, "co64");
        if (stts == null || stsc == null || stsz == null || stco == null)
            return [];

        var sizes = ReadSizes(moov, stsz.Value);
        var starts = ReadStarts(moov, stts.Value, sizes.Count);
        var offsets = ReadOffsets(moov, stsc.Value, stco.Value, sizes);
        var count = Math.Min(sizes.Count, Math.Min(starts.Count, offsets.Count));
        var result = new List<TimedSample>(count);
        long used = 0;
        for (var i = 0; i < count; i++)
        {
            var size = sizes[i];
            if (size <= 0 || size > MaxSampleBytes || offsets[i] < 0)
                continue;
            if (used + size > MaxCueBytes)
                break;
            var bytes = new byte[size];
            stream.Position = offsets[i];
            if (stream.Read(bytes, 0, size) != size)
                break;
            used += size;
            var text = coding switch
            {
                "wvtt" => DecodeWvtt(bytes),
                _ => DecodeTx3g(bytes)
            };
            var end = i + 1 < starts.Count ? starts[i + 1] : starts[i];
            result.Add(new TimedSample(starts[i], end, CleanText(text)));
        }

        return result;
    }

    private static string DecodeTx3g(byte[] sample)
    {
        if (sample.Length < 2)
            return "";
        var length = BinaryPrimitives.ReadUInt16BigEndian(sample);
        if (length > sample.Length - 2)
            length = (ushort)Math.Max(0, sample.Length - 2);
        if (length == 0)
            return "";
        var text = sample.AsSpan(2, length);
        if (text.Length >= 2 && text[1] == 0 && text[0] != 0)
            return Encoding.BigEndianUnicode.GetString(text);
        return Encoding.UTF8.GetString(text);
    }

    private static string DecodeWvtt(byte[] sample)
    {
        var pieces = new List<string>();
        foreach (var box in Children(sample, 0, sample.Length))
        {
            if (box.Type is "vttc" or "vtte")
            {
                foreach (var inner in Children(sample, box.Content, box.End))
                {
                    if (inner.Type == "payl")
                        pieces.Add(Encoding.UTF8.GetString(sample, inner.Content, inner.End - inner.Content));
                }
            }
            else if (box.Type == "payl")
            {
                pieces.Add(Encoding.UTF8.GetString(sample, box.Content, box.End - box.Content));
            }
        }

        if (pieces.Count > 0)
            return string.Join("\n", pieces);
        return Encoding.UTF8.GetString(sample);
    }

    private static List<int> ReadSizes(byte[] data, Box stsz)
    {
        var offset = stsz.Content;
        if (offset + 12 > stsz.End)
            return [];
        var sampleSize = ReadU32(data, offset + 4);
        var count = ReadU32(data, offset + 8);
        if (count > 200_000)
            return [];
        var sizes = new List<int>(count);
        if (sampleSize > 0)
        {
            for (var i = 0; i < count; i++)
                sizes.Add(sampleSize);
            return sizes;
        }

        if (offset + 12 + count * 4 > stsz.End)
            return [];
        for (var i = 0; i < count; i++)
            sizes.Add(ReadU32(data, offset + 12 + i * 4));
        return sizes;
    }

    private static List<long> ReadStarts(byte[] data, Box stts, int sampleCount)
    {
        var offset = stts.Content;
        if (offset + 8 > stts.End || sampleCount <= 0)
            return [];
        var entries = ReadU32(data, offset + 4);
        var starts = new List<long>(sampleCount + 1);
        long time = 0;
        var cursor = offset + 8;
        for (var i = 0; i < entries && starts.Count < sampleCount; i++)
        {
            if (cursor + 8 > stts.End)
                break;
            var count = ReadU32(data, cursor);
            var delta = ReadU32(data, cursor + 4);
            cursor += 8;
            for (var n = 0; n < count && starts.Count < sampleCount; n++)
            {
                starts.Add(time);
                time += delta;
            }
        }

        while (starts.Count < sampleCount)
            starts.Add(time);
        starts.Add(time);
        return starts;
    }

    private static List<long> ReadOffsets(byte[] data, Box stsc, Box stco, List<int> sizes)
    {
        var chunks = ReadChunkOffsets(data, stco);
        var map = ReadChunkMap(data, stsc);
        if (chunks.Count == 0 || map.Count == 0 || sizes.Count == 0)
            return [];

        var offsets = new List<long>(sizes.Count);
        var sample = 0;
        for (var chunk = 0; chunk < chunks.Count && sample < sizes.Count; chunk++)
        {
            var perChunk = SamplesInChunk(map, chunk + 1);
            var cursor = chunks[chunk];
            for (var n = 0; n < perChunk && sample < sizes.Count; n++)
            {
                offsets.Add(cursor);
                cursor += sizes[sample];
                sample++;
            }
        }

        return offsets;
    }

    private static List<long> ReadChunkOffsets(byte[] data, Box stco)
    {
        var offset = stco.Content;
        if (offset + 8 > stco.End)
            return [];
        var count = ReadU32(data, offset + 4);
        if (count > 200_000)
            return [];
        var wide = stco.Type == "co64";
        var width = wide ? 8 : 4;
        if (offset + 8 + (long)count * width > stco.End)
            return [];
        var chunks = new List<long>(count);
        for (var i = 0; i < count; i++)
        {
            var at = offset + 8 + i * width;
            chunks.Add(wide ? (long)ReadU64(data, at) : ReadU32(data, at));
        }

        return chunks;
    }

    private static List<(int First, int PerChunk)> ReadChunkMap(byte[] data, Box stsc)
    {
        var offset = stsc.Content;
        if (offset + 8 > stsc.End)
            return [];
        var count = ReadU32(data, offset + 4);
        if (count > 100_000 || offset + 8 + (long)count * 12 > stsc.End)
            return [];
        var map = new List<(int First, int PerChunk)>(count);
        for (var i = 0; i < count; i++)
        {
            var at = offset + 8 + i * 12;
            var first = ReadU32(data, at);
            var per = ReadU32(data, at + 4);
            if (first > 0 && per > 0)
                map.Add((first, per));
        }

        return map;
    }

    private static int SamplesInChunk(List<(int First, int PerChunk)> map, int chunkNumber)
    {
        var per = map[0].PerChunk;
        foreach (var entry in map)
        {
            if (entry.First <= chunkNumber)
                per = entry.PerChunk;
            else
                break;
        }

        return per;
    }

    private static string SampleCoding(byte[] data, Box stsd)
    {
        var offset = stsd.Content;
        if (offset + 8 > stsd.End)
            return "";
        var count = ReadU32(data, offset + 4);
        var cursor = offset + 8;
        for (var i = 0; i < count && cursor + 8 <= stsd.End; i++)
        {
            var size = ReadU32(data, cursor);
            if (size < 8 || cursor + size > stsd.End)
                break;
            var type = TypeAt(data, cursor + 4);
            if (type is "tx3g" or "text" or "wvtt")
                return type;
            cursor += size;
        }

        return "";
    }

    private static bool TryTimescale(byte[] data, Box mdhd, out int timescale, out string language)
    {
        timescale = 0;
        language = "";
        var offset = mdhd.Content;
        if (offset >= mdhd.End)
            return false;
        var version = data[offset];
        int scaleAt;
        int languageAt;
        if (version == 1)
        {
            scaleAt = offset + 20;
            languageAt = offset + 32;
        }
        else
        {
            scaleAt = offset + 12;
            languageAt = offset + 20;
        }

        if (languageAt + 2 > mdhd.End)
            return false;
        timescale = ReadU32(data, scaleAt);
        language = UnpackLanguage(BinaryPrimitives.ReadUInt16BigEndian(data.AsSpan(languageAt)));
        return timescale > 0;
    }

    private static string TrackName(byte[] data, Box trak, Box mdia)
    {
        var hdlr = FindChild(data, mdia, "hdlr");
        if (hdlr != null)
        {
            var name = HandlerName(data, hdlr.Value);
            if (!string.IsNullOrWhiteSpace(name))
                return name.Trim();
        }

        var named = FindDescendant(data, trak, "name");
        if (named == null)
            return "";
        return TextAfterFlags(data, named.Value).Trim();
    }

    private static string HandlerName(byte[] data, Box hdlr)
    {
        var start = hdlr.Content + 24;
        if (start >= hdlr.End)
            return "";
        var length = hdlr.End - start;
        return CleanName(Encoding.UTF8.GetString(data, start, length));
    }

    private static string TextAfterFlags(byte[] data, Box box)
    {
        var start = box.Content;
        if (start + 4 <= box.End)
            start += 4;
        if (start >= box.End)
            return "";
        return CleanName(Encoding.UTF8.GetString(data, start, box.End - start));
    }

    private static string CleanName(string value)
    {
        var cut = value.IndexOf('\0');
        if (cut >= 0)
            value = value[..cut];
        return value.Trim();
    }

    private static string UnpackLanguage(ushort packed)
    {
        packed &= 0x7FFF;
        if (packed == 0)
            return "";
        var chars = new[]
        {
            (char)(((packed >> 10) & 0x1F) + 0x60),
            (char)(((packed >> 5) & 0x1F) + 0x60),
            (char)((packed & 0x1F) + 0x60)
        };
        var text = new string(chars);
        return text is "und" or "```" ? "" : text;
    }

    private static bool IsChinese(string language, string label)
    {
        var lang = language.Trim().ToLowerInvariant().Replace('_', '-');
        if (lang is "zh" or "zho" or "chi" or "cmn" or "yue" || lang.StartsWith("zh-", StringComparison.Ordinal) || lang.StartsWith("chi", StringComparison.Ordinal))
            return true;
        return label.Contains("中文", StringComparison.Ordinal)
            || label.Contains("简体", StringComparison.Ordinal)
            || label.Contains("繁体", StringComparison.Ordinal)
            || label.Contains("Chinese", StringComparison.OrdinalIgnoreCase);
    }

    private static int ToMs(long units, int timescale)
    {
        var ms = units * 1000d / timescale;
        if (ms < 0 || ms > int.MaxValue)
            return 0;
        return (int)Math.Round(ms);
    }

    private static List<SubtitleCue> ParseSrt(string text)
    {
        var cues = new List<SubtitleCue>();
        var blocks = text.Replace("\r\n", "\n").Replace('\r', '\n').Split("\n\n", StringSplitOptions.RemoveEmptyEntries);
        foreach (var block in blocks)
        {
            var lines = block.Split('\n');
            var arrow = -1;
            for (var i = 0; i < lines.Length; i++)
            {
                if (lines[i].Contains("-->", StringComparison.Ordinal))
                {
                    arrow = i;
                    break;
                }
            }

            if (arrow < 0 || !TryRange(lines[arrow], out var start, out var end))
                continue;
            var body = string.Join("\n", lines.Skip(arrow + 1)).Trim();
            body = SimpleTag.Replace(body, "");
            if (body.Length == 0 || end <= start)
                continue;
            cues.Add(new SubtitleCue { StartMs = start, EndMs = end, Text = body });
        }

        return cues;
    }

    private static List<SubtitleCue> ParseAss(string text)
    {
        var cues = new List<SubtitleCue>();
        var events = false;
        var textIndex = 9;
        foreach (var raw in text.Replace("\r\n", "\n").Replace('\r', '\n').Split('\n'))
        {
            var line = raw.Trim();
            if (line.Length == 0)
                continue;
            if (line.StartsWith("[", StringComparison.Ordinal))
            {
                events = line.Equals("[Events]", StringComparison.OrdinalIgnoreCase);
                continue;
            }

            if (!events)
                continue;
            if (line.StartsWith("Format:", StringComparison.OrdinalIgnoreCase))
            {
                var fields = line[7..].Split(',');
                for (var i = 0; i < fields.Length; i++)
                {
                    if (fields[i].Trim().Equals("Text", StringComparison.OrdinalIgnoreCase))
                        textIndex = i;
                }

                continue;
            }

            if (!line.StartsWith("Dialogue:", StringComparison.OrdinalIgnoreCase))
                continue;
            var parts = line[9..].Split(',', textIndex + 1);
            if (parts.Length <= textIndex)
                continue;
            if (!TryAssTime(parts[1], out var start) || !TryAssTime(parts.Length > 2 ? parts[2] : "", out var end) || end <= start)
                continue;
            var body = AssOverride.Replace(parts[textIndex], "");
            body = body.Replace("\\N", "\n", StringComparison.Ordinal).Replace("\\n", "\n", StringComparison.Ordinal).Replace("\\h", " ", StringComparison.Ordinal);
            body = body.Trim();
            if (body.Length == 0)
                continue;
            cues.Add(new SubtitleCue { StartMs = start, EndMs = end, Text = body });
        }

        return cues;
    }

    private static bool TryRange(string line, out int start, out int end)
    {
        start = 0;
        end = 0;
        var parts = line.Split("-->", 2, StringSplitOptions.TrimEntries);
        return parts.Length == 2 && TrySrtTime(parts[0], out start) && TrySrtTime(parts[1], out end);
    }

    private static bool TrySrtTime(string text, out int ms)
    {
        ms = 0;
        var match = Regex.Match(text.Trim(), @"(\d+):(\d{2}):(\d{2})[,.](\d{1,3})");
        if (!match.Success)
            return false;
        var fraction = match.Groups[4].Value;
        if (fraction.Length == 1)
            fraction += "00";
        else if (fraction.Length == 2)
            fraction += "0";
        ms = (int.Parse(match.Groups[1].Value) * 3600 + int.Parse(match.Groups[2].Value) * 60 + int.Parse(match.Groups[3].Value)) * 1000
            + int.Parse(fraction);
        return true;
    }

    private static bool TryAssTime(string text, out int ms)
    {
        ms = 0;
        var match = Regex.Match(text.Trim(), @"(\d+):(\d{2}):(\d{2})[.](\d{1,3})");
        if (!match.Success)
            return false;
        var fraction = match.Groups[4].Value;
        var fracMs = fraction.Length switch
        {
            1 => int.Parse(fraction) * 100,
            2 => int.Parse(fraction) * 10,
            _ => int.Parse(fraction[..3])
        };
        ms = (int.Parse(match.Groups[1].Value) * 3600 + int.Parse(match.Groups[2].Value) * 60 + int.Parse(match.Groups[3].Value)) * 1000
            + fracMs;
        return true;
    }

    private static string CleanText(string text)
    {
        return text.Replace('\0', ' ').Trim();
    }

    private static string DecodeText(byte[] bytes) =>
        TagReader.DecodeLegacyBytes(bytes);

    private static bool TryReadMoov(FileStream stream, out byte[] moov)
    {
        moov = [];
        stream.Position = 0;
        while (stream.Position + 8 <= stream.Length)
        {
            var start = stream.Position;
            var header = new byte[8];
            if (stream.Read(header, 0, 8) != 8)
                return false;
            var size = (long)BinaryPrimitives.ReadUInt32BigEndian(header);
            var type = Encoding.ASCII.GetString(header, 4, 4);
            var headerSize = 8;
            if (size == 1)
            {
                var wide = new byte[8];
                if (stream.Read(wide, 0, 8) != 8)
                    return false;
                size = (long)BinaryPrimitives.ReadUInt64BigEndian(wide);
                headerSize = 16;
            }
            else if (size == 0)
            {
                size = stream.Length - start;
            }

            if (size < headerSize || start + size > stream.Length)
                return false;
            if (type == "moov")
            {
                if (size > MaxMoovBytes)
                    return false;
                moov = new byte[size - headerSize];
                stream.Position = start + headerSize;
                return stream.Read(moov, 0, moov.Length) == moov.Length;
            }

            stream.Position = start + size;
        }

        return false;
    }

    private static Box? FindChild(byte[] data, Box parent, string type)
    {
        foreach (var box in Children(data, parent.Content, parent.End))
        {
            if (box.Type == type)
                return box;
        }

        return null;
    }

    private static Box? FindDescendant(byte[] data, Box parent, string type)
    {
        foreach (var box in Children(data, parent.Content, parent.End))
        {
            if (box.Type == type)
                return box;
            var nested = FindDescendant(data, box, type);
            if (nested != null)
                return nested;
        }

        return null;
    }

    private static IEnumerable<Box> Children(byte[] data, int start, int end)
    {
        var cursor = start;
        while (cursor + 8 <= end)
        {
            var size = ReadU32(data, cursor);
            var type = TypeAt(data, cursor + 4);
            var header = 8;
            long wide = size;
            if (size == 1)
            {
                if (cursor + 16 > end)
                    yield break;
                wide = (long)ReadU64(data, cursor + 8);
                header = 16;
            }
            else if (size == 0)
            {
                wide = end - cursor;
            }

            if (wide < header || cursor + wide > end)
                yield break;
            var boxEnd = cursor + (int)wide;
            yield return new Box(cursor, header, boxEnd, type);
            cursor = boxEnd;
        }
    }

    private static int ReadU32(byte[] data, int offset) =>
        (int)BinaryPrimitives.ReadUInt32BigEndian(data.AsSpan(offset));

    private static ulong ReadU64(byte[] data, int offset) =>
        BinaryPrimitives.ReadUInt64BigEndian(data.AsSpan(offset));

    private static string TypeAt(byte[] data, int offset) =>
        Encoding.ASCII.GetString(data, offset, 4);

    private readonly record struct Box(int Start, int Header, int End, string Type)
    {
        public int Content => Start + Header;
    }

    private readonly record struct TimedSample(long Start, long End, string Text);
}
