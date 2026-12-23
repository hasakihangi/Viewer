namespace Dict;

public sealed record WordEntry(
    string Expression,
    string Reading,
    string PartOfSpeech,
    IReadOnlyList<string> Meanings,
    string Source,
    string? ExtraJson = null);

public sealed record DictionaryBuildResult(
    string Id,
    string Title,
    int EntryCount,
    string Format,
    IReadOnlyList<string> Capabilities);

public sealed record DictionaryInfo(
    string Id,
    string Name,
    bool Enabled,
    string Format,
    IReadOnlyList<string> Capabilities);

public sealed record WordSpan(
    int Start,
    int Length,
    string Surface,
    string BaseForm,
    string Reading,
    string PartOfSpeech);

public sealed record LineWords(
    int Index,
    IReadOnlyList<WordSpan> Words);

public sealed record GlossEntry(
    string Expression,
    string Reading,
    string PartOfSpeech,
    IReadOnlyList<string> Meanings,
    string? ExtraJson = null);

public sealed record GlossGroup(
    string Id,
    string Name,
    string Format,
    IReadOnlyList<GlossEntry> Entries);

public sealed record WordDetail(
    string Surface,
    string BaseForm,
    string Reading,
    IReadOnlyList<GlossGroup> Groups);

public sealed record EnableState(
    bool Ready,
    IReadOnlyList<string> Enabled);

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
