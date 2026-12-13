namespace JpDict;

public sealed class LyricAnalyzer : IDisposable
{
    private static readonly HashSet<string> ContentPos =
    [
        "名詞",
        "動詞",
        "形容詞",
        "副詞",
        "連体詞",
        "感動詞",
        "接続詞"
    ];

    private readonly JapaneseTokenizer _tokenizer;
    private readonly DictionaryStore? _store;

    public LyricAnalyzer(string? mecabDicDir = null)
    {
        _tokenizer = new JapaneseTokenizer(mecabDicDir);
    }

    public LyricAnalyzer(DictionaryStore store, string? mecabDicDir = null)
        : this(mecabDicDir)
    {
        _store = store;
    }

    public LyricAnalysis Analyze(string line, bool allowClickableWithoutDictHit = false, string? source = null)
    {
        if (_store == null)
            throw new InvalidOperationException("未绑定词库。");
        return Analyze(line, (word, reading) => _store.Lookup(word, reading, source), allowClickableWithoutDictHit);
    }

    public LyricAnalysis Analyze(string line, Func<string, string?, IReadOnlyList<WordEntry>> lookup, bool allowClickableWithoutDictHit = false)
    {
        var rawTokens = _tokenizer.Tokenize(line);
        var tokens = new List<LyricToken>(rawTokens.Count);
        var clickableTokens = new List<LyricToken>();
        int clickId = 1;

        for (int i = 0; i < rawTokens.Count; i++)
        {
            var raw = rawTokens[i];
            bool isContentWord = IsContentWord(raw);
            IReadOnlyList<WordEntry> entries = Array.Empty<WordEntry>();

            if (isContentWord)
            {
                entries = lookup(raw.BaseForm, raw.ReadingHiragana);
                if (entries.Count == 0 && !string.Equals(raw.Surface, raw.BaseForm, StringComparison.Ordinal))
                    entries = lookup(raw.Surface, raw.ReadingHiragana);
            }

            bool clickable = isContentWord && (entries.Count > 0 || allowClickableWithoutDictHit);
            int? assignedId = clickable ? clickId++ : null;

            var token = new LyricToken(
                Index: i,
                Surface: raw.Surface,
                BaseForm: raw.BaseForm,
                ReadingKatakana: raw.ReadingKatakana,
                ReadingHiragana: raw.ReadingHiragana,
                PartOfSpeech: raw.PartOfSpeech,
                SubPartOfSpeech: raw.SubPartOfSpeech,
                Start: raw.Start,
                Length: raw.Length,
                Clickable: clickable,
                ClickId: assignedId,
                Entries: entries);

            tokens.Add(token);
            if (clickable)
                clickableTokens.Add(token);
        }

        return new LyricAnalysis(line, tokens, clickableTokens);
    }

    private static bool IsContentWord(RawToken token)
    {
        if (string.IsNullOrWhiteSpace(token.Surface))
            return false;
        if (!ContentPos.Contains(token.PartOfSpeech))
            return false;
        if (token.PartOfSpeech == "名詞" && token.SubPartOfSpeech == "数")
            return false;
        return KanaUtil.ContainsJapanese(token.Surface);
    }

    public void Dispose() => _tokenizer.Dispose();
}
