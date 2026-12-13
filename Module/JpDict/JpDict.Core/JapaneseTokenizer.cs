using NMeCab.Specialized;

namespace JpDict;

public sealed record RawToken(
    string Surface,
    string BaseForm,
    string ReadingKatakana,
    string ReadingHiragana,
    string PartOfSpeech,
    string SubPartOfSpeech,
    int Start,
    int Length);

public sealed class JapaneseTokenizer : IDisposable
{
    private readonly MeCabIpaDicTagger _tagger;

    public JapaneseTokenizer(string? dicDir = null)
    {
        _tagger = string.IsNullOrWhiteSpace(dicDir)
            ? MeCabIpaDicTagger.Create()
            : MeCabIpaDicTagger.Create(dicDir);
    }

    public IReadOnlyList<RawToken> Tokenize(string text)
    {
        if (string.IsNullOrEmpty(text))
            return Array.Empty<RawToken>();

        var nodes = _tagger.Parse(text);
        var result = new List<RawToken>(nodes.Length);
        int cursor = 0;

        foreach (var node in nodes)
        {
            string surface = node.Surface ?? string.Empty;
            if (surface.Length == 0)
                continue;

            int pos = text.IndexOf(surface, cursor, StringComparison.Ordinal);
            if (pos < 0)
                pos = cursor;

            // Preserve any skipped whitespace between tokens so Start/Length map cleanly back to the line.
            if (pos > cursor)
            {
                string gap = text.Substring(cursor, pos - cursor);
                result.Add(new RawToken(gap, gap, string.Empty, string.Empty, "記号", "空白", cursor, gap.Length));
            }

            string baseForm = string.IsNullOrWhiteSpace(node.OriginalForm) || node.OriginalForm == "*"
                ? surface
                : node.OriginalForm;

            string readingKata = string.IsNullOrWhiteSpace(node.Reading) || node.Reading == "*"
                ? string.Empty
                : node.Reading;

            string readingHira = KanaUtil.KatakanaToHiragana(readingKata);
            string pos1 = node.PartsOfSpeech ?? string.Empty;
            string pos2 = node.PartsOfSpeechSection1 ?? string.Empty;

            result.Add(new RawToken(surface, baseForm, readingKata, readingHira, pos1, pos2, pos, surface.Length));
            cursor = pos + surface.Length;
        }

        if (cursor < text.Length)
        {
            string tail = text.Substring(cursor);
            result.Add(new RawToken(tail, tail, string.Empty, string.Empty, "記号", "空白", cursor, tail.Length));
        }

        return result;
    }

    public void Dispose() => _tagger.Dispose();
}
