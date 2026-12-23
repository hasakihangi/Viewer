namespace Dict;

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
    private readonly DictStore? _store;

    public LyricAnalyzer(string? mecabDicDir = null)
    {
        _tokenizer = new JapaneseTokenizer(mecabDicDir);
    }

    public LyricAnalyzer(DictStore store, string? mecabDicDir = null)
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

    public IReadOnlyList<WordSpan> AnalyzeSpans(string line, Func<string, bool> wordExists, Func<string, string?>? lookupReading = null)
    {
        if (string.IsNullOrWhiteSpace(line))
            return [];

        var rawTokens = _tokenizer.Tokenize(line);
        var spans = new List<WordSpan>();
        int i = 0;

        while (i < rawTokens.Count)
        {
            var first = rawTokens[i];
            if (IsSkippedToken(first))
            {
                i++;
                continue;
            }

            bool merged = false;
            int maxLen = Math.Min(4, rawTokens.Count - i);
            for (int len = maxLen; len >= 2; len--)
            {
                bool valid = true;
                for (int k = 0; k < len; k++)
                {
                    if (IsSkippedToken(rawTokens[i + k]))
                    {
                        valid = false;
                        break;
                    }
                }
                if (!valid)
                    continue;
                if (len == 2 && first.PartOfSpeech == "助詞")
                    continue;

                var last = rawTokens[i + len - 1];
                int spanLen = (last.Start + last.Length) - first.Start;
                string joinedSurface = line.Substring(first.Start, spanLen);
                if (!KanaUtil.ContainsJapanese(joinedSurface))
                    continue;

                string joinedBase = string.Concat(
                    joinedSurface.AsSpan(0, joinedSurface.Length - last.Length),
                    last.BaseForm);

                string? matchedForm = null;
                if (wordExists(joinedSurface))
                    matchedForm = joinedSurface;
                else if (!string.Equals(joinedBase, joinedSurface, StringComparison.Ordinal) && wordExists(joinedBase))
                    matchedForm = joinedBase;

                if (matchedForm != null)
                {
                    string? dictReading = lookupReading?.Invoke(joinedSurface)
                        ?? (!string.Equals(matchedForm, joinedSurface, StringComparison.Ordinal) ? lookupReading?.Invoke(matchedForm) : null);
                    string reading = !string.IsNullOrWhiteSpace(dictReading)
                        ? dictReading
                        : CombineReadings(rawTokens, i, i + len - 1);
                    spans.Add(new WordSpan(first.Start, spanLen, joinedSurface, matchedForm, reading, first.PartOfSpeech));
                    i += len;
                    merged = true;
                    break;
                }
            }
            if (merged)
                continue;

            if (IsContentWord(first) && first.PartOfSpeech is "動詞" or "形容詞")
            {
                int endIdx = i;
                while (endIdx + 1 < rawTokens.Count)
                {
                    var next = rawTokens[endIdx + 1];
                    if (IsSkippedToken(next))
                        break;
                    if (next.PartOfSpeech == "助動詞"
                        || (next.PartOfSpeech == "動詞" && next.SubPartOfSpeech is "非自立" or "接尾"))
                    {
                        endIdx++;
                        continue;
                    }
                    if (next.PartOfSpeech == "助詞"
                        && next.SubPartOfSpeech == "接続助詞"
                        && next.Surface is "て" or "で"
                        && endIdx + 2 < rawTokens.Count)
                    {
                        var after = rawTokens[endIdx + 2];
                        if (after.PartOfSpeech == "助動詞"
                            || (after.PartOfSpeech == "動詞" && after.SubPartOfSpeech is "非自立" or "接尾"))
                        {
                            endIdx += 2;
                            continue;
                        }
                    }
                    break;
                }

                if (endIdx > i)
                {
                    var last = rawTokens[endIdx];
                    int spanLen = (last.Start + last.Length) - first.Start;
                    string combinedSurface = line.Substring(first.Start, spanLen);
                    string? matchedForm = null;
                    if (wordExists(combinedSurface))
                        matchedForm = combinedSurface;
                    else if (wordExists(first.BaseForm))
                        matchedForm = first.BaseForm;
                    else
                        matchedForm = FindDeinflectedMatch(combinedSurface, wordExists);

                    if (matchedForm != null)
                    {
                        string reading = CombineReadings(rawTokens, i, endIdx);
                        spans.Add(new WordSpan(first.Start, spanLen, combinedSurface, matchedForm, reading, first.PartOfSpeech));
                        i = endIdx + 1;
                        continue;
                    }
                }
            }

            if (IsContentWord(first))
            {
                string? matchedForm = null;
                if (wordExists(first.BaseForm))
                    matchedForm = first.BaseForm;
                else if (!string.Equals(first.Surface, first.BaseForm, StringComparison.Ordinal) && wordExists(first.Surface))
                    matchedForm = first.Surface;
                else
                    matchedForm = FindDeinflectedMatch(first.Surface, wordExists);

                if (matchedForm != null)
                {
                    spans.Add(new WordSpan(first.Start, first.Length, first.Surface, matchedForm, first.ReadingHiragana, first.PartOfSpeech));
                }
            }

            i++;
        }

        return spans;
    }

    private static bool IsSkippedToken(RawToken token) =>
        string.IsNullOrWhiteSpace(token.Surface) || token.PartOfSpeech == "記号";

    private static string CombineReadings(IReadOnlyList<RawToken> tokens, int startIdx, int endIdx)
    {
        var sb = new System.Text.StringBuilder();
        for (int k = startIdx; k <= endIdx; k++)
        {
            var r = tokens[k].ReadingHiragana;
            sb.Append(string.IsNullOrEmpty(r) ? tokens[k].Surface : r);
        }
        return sb.ToString();
    }

    private static string? FindDeinflectedMatch(string surface, Func<string, bool> wordExists)
    {
        foreach (var candidate in Deinflector.Candidates(surface))
        {
            if (wordExists(candidate))
                return candidate;
        }
        return null;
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
