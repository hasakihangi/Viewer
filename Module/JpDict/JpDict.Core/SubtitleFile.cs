using System.Text;
using System.Text.RegularExpressions;

namespace JpDict;

public sealed record SubtitleLine(int Number, string Timestamp, string Text);

/// <summary>
/// Reads timed lyric/subtitle files: .lrc (including bilingual lines sharing a timestamp)
/// and .srt.
/// </summary>
public static class SubtitleFile
{
    private static readonly Regex LrcTag = new(@"\[(?<tag>[a-zA-Z]{2}):(?<value>[^\]]*)\]", RegexOptions.Compiled);
    private static readonly Regex LrcTime = new(@"\[(?<m>\d{1,3}):(?<s>\d{2})(?:[.:](?<f>\d{1,3}))?\]", RegexOptions.Compiled);
    private static readonly Regex SrtTime = new(@"^(?<start>\d{2}:\d{2}:\d{2},\d{3})\s+-->\s+(?<end>\d{2}:\d{2}:\d{2},\d{3})", RegexOptions.Compiled);

    public static IReadOnlyList<SubtitleLine> Read(string path)
    {
        string ext = Path.GetExtension(path).ToLowerInvariant();
        string content = ReadText(path);
        return ext switch
        {
            ".lrc" => ReadLrc(content),
            ".srt" => ReadSrt(content),
            _ => throw new NotSupportedException($"暂不支持 {ext} 文件，目前支持 .lrc 和 .srt。")
        };
    }

    private static string ReadText(string path)
    {
        byte[] bytes = File.ReadAllBytes(path);
        if (bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF)
            return Encoding.UTF8.GetString(bytes, 3, bytes.Length - 3);
        return Encoding.UTF8.GetString(bytes);
    }

    private static List<SubtitleLine> ReadLrc(string content)
    {
        var lines = new List<SubtitleLine>();
        int number = 0;

        foreach (string raw in content.Split('\n'))
        {
            string line = raw.TrimEnd('\r');
            if (string.IsNullOrWhiteSpace(line))
                continue;

            var times = LrcTime.Matches(line);
            if (times.Count == 0)
            {
                if (LrcTag.IsMatch(line))
                    continue;
                lines.Add(new SubtitleLine(++number, "", line.Trim()));
                continue;
            }

            string text = LrcTime.Replace(line, "").Trim();
            if (text.Length == 0)
                continue;

            foreach (Match time in times)
            {
                string stamp = $"{int.Parse(time.Groups["m"].Value):00}:{time.Groups["s"].Value}.{time.Groups["f"].Value}";
                lines.Add(new SubtitleLine(++number, stamp, text));
            }
        }

        return lines;
    }

    private static List<SubtitleLine> ReadSrt(string content)
    {
        var lines = new List<SubtitleLine>();
        string[] blocks = Regex.Split(content.Replace("\r\n", "\n"), @"\n\s*\n");
        int number = 0;

        foreach (string block in blocks)
        {
            string[] rows = block.Split('\n', StringSplitOptions.RemoveEmptyEntries);
            if (rows.Length == 0)
                continue;

            int textStart = 0;
            string stamp = "";
            if (rows.Length > 1 && int.TryParse(rows[0].Trim(), out _))
                textStart = 1;
            if (textStart < rows.Length && SrtTime.IsMatch(rows[textStart].Trim()))
            {
                var m = SrtTime.Match(rows[textStart].Trim());
                stamp = $"{m.Groups["start"].Value} --> {m.Groups["end"].Value}";
                textStart++;
            }

            string text = string.Join(" ", rows.Skip(textStart).Select(r => r.Trim()));
            if (text.Length == 0)
                continue;

            lines.Add(new SubtitleLine(++number, stamp, text));
        }

        return lines;
    }
}
