namespace JpDict;

public sealed record WordEntry(
    string Expression,
    string Reading,
    string PartOfSpeech,
    IReadOnlyList<string> Meanings,
    string Source);

public sealed record LyricToken(
    int Index,
    string Surface,
    string BaseForm,
    string ReadingKatakana,
    string ReadingHiragana,
    string PartOfSpeech,
    string SubPartOfSpeech,
    int Start,
    int Length,
    bool Clickable,
    int? ClickId,
    IReadOnlyList<WordEntry> Entries);

public sealed record LyricAnalysis(
    string OriginalText,
    IReadOnlyList<LyricToken> Tokens,
    IReadOnlyList<LyricToken> ClickableTokens);
