namespace JpDict;

/// <summary>
/// Lightweight rule-based Japanese deinflector inspired by Yomitan.
/// Used as a fallback when MeCab's OriginalForm does not match a dictionary entry
/// (e.g., colloquial contractions like 食べちゃう, やってる, わかんない, 飲んどく).
/// </summary>
public static class Deinflector
{
    private readonly record struct Rule(string KanaIn, string KanaOut);

    private static readonly Rule[] Rules =
    [
        // Colloquial contractions
        new("ちゃった", "て"),
        new("じゃった", "で"),
        new("ちゃって", "て"),
        new("じゃって", "で"),
        new("ちゃう", "て"),
        new("じゃう", "で"),
        new("ちゃいます", "て"),
        new("じゃいます", "で"),
        new("てる", "て"),
        new("でる", "で"),
        new("てた", "て"),
        new("でた", "で"),
        new("てない", "て"),
        new("でない", "で"),
        new("とく", "て"),
        new("どく", "で"),
        new("といた", "て"),
        new("どいた", "で"),
        new("なきゃ", "ない"),
        new("なくちゃ", "ない"),
        new("なけりゃ", "ない"),
        new("なきゃいけない", "ない"),
        new("んない", "らない"),
        new("んない", "れない"),
        new("んなかった", "らなかった"),
        new("きゃ", "ければ"),
        new("じゃ", "では"),

        // Polite / compound endings
        new("ませんでした", "ます"),
        new("ません", "ます"),
        new("ました", "ます"),
        new("まして", "ます"),
        new("ましょう", "ます"),
        new("ます", "る"),
        new("います", "う"),
        new("きます", "く"),
        new("ぎます", "ぐ"),
        new("します", "す"),
        new("ちます", "つ"),
        new("にます", "ぬ"),
        new("びます", "ぶ"),
        new("みます", "む"),
        new("ります", "る"),

        // Negative / past / desiderative / conditional
        new("くなかった", "い"),
        new("くない", "い"),
        new("かった", "い"),
        new("くて", "い"),
        new("ければ", "い"),
        new("なかった", "ない"),
        new("なくて", "ない"),
        new("なければ", "ない"),
        new("ない", "る"),
        new("わない", "う"),
        new("かない", "く"),
        new("がない", "ぐ"),
        new("さない", "す"),
        new("たない", "つ"),
        new("なない", "ぬ"),
        new("ばない", "ぶ"),
        new("まない", "む"),
        new("らない", "る"),
        new("たかった", "たい"),
        new("たくない", "たい"),
        new("たい", "る"),
        new("いたい", "う"),
        new("きたい", "く"),
        new("ぎたい", "ぐ"),
        new("したい", "す"),
        new("ちたい", "つ"),
        new("にたい", "ぬ"),
        new("びたい", "ぶ"),
        new("みたい", "む"),
        new("りたい", "る"),

        // Causative / passive / potential
        new("させる", "る"),
        new("られる", "る"),
        new("わせる", "う"),
        new("かせる", "く"),
        new("がせる", "ぐ"),
        new("させる", "す"),
        new("たせる", "つ"),
        new("なせる", "ぬ"),
        new("ばせる", "ぶ"),
        new("ませる", "む"),
        new("らせる", "る"),
        new("われる", "う"),
        new("かれる", "く"),
        new("がれる", "ぐ"),
        new("される", "す"),
        new("たれる", "つ"),
        new("なれる", "ぬ"),
        new("ばれる", "ぶ"),
        new("まれる", "む"),
        new("られる", "る"),
        new("せる", "る"),
        new("れる", "る"),

        // Te-form / Ta-form
        new("った", "う"),
        new("った", "つ"),
        new("った", "る"),
        new("って", "う"),
        new("って", "つ"),
        new("って", "る"),
        new("んだ", "ぬ"),
        new("んだ", "ぶ"),
        new("んだ", "む"),
        new("んで", "ぬ"),
        new("んで", "ぶ"),
        new("んで", "む"),
        new("いた", "く"),
        new("いて", "く"),
        new("いだ", "ぐ"),
        new("いで", "ぐ"),
        new("した", "す"),
        new("して", "す"),
        new("した", "する"),
        new("して", "する"),
        new("た", "る"),
        new("て", "る"),
        new("たら", "る"),
        new("ったら", "う"),
        new("ったら", "つ"),
        new("ったら", "る"),
        new("んだら", "ぬ"),
        new("んだら", "ぶ"),
        new("んだら", "む"),
        new("いたら", "く"),
        new("いだら", "ぐ"),
        new("したら", "す"),

        // Volitional / conditional / imperative
        new("よう", "る"),
        new("おう", "う"),
        new("こう", "く"),
        new("ごう", "ぐ"),
        new("そう", "す"),
        new("とう", "つ"),
        new("のう", "ぬ"),
        new("ぼう", "ぶ"),
        new("もう", "む"),
        new("ろう", "る"),
        new("えば", "う"),
        new("けば", "く"),
        new("げば", "ぐ"),
        new("せば", "す"),
        new("てば", "つ"),
        new("ねば", "ぬ"),
        new("べば", "ぶ"),
        new("めば", "む"),
        new("れば", "る")
    ];

    public static IReadOnlyList<string> Candidates(string surface, int maxDepth = 3)
    {
        if (string.IsNullOrWhiteSpace(surface) || surface.Length < 2)
            return [];

        var results = new List<string>();
        var seen = new HashSet<string>(StringComparer.Ordinal) { surface };
        var queue = new Queue<(string Term, int Depth)>();
        queue.Enqueue((surface, 0));

        while (queue.Count > 0 && results.Count < 24)
        {
            var (term, depth) = queue.Dequeue();
            if (depth >= maxDepth)
                continue;

            foreach (var rule in Rules)
            {
                if (term.Length <= rule.KanaIn.Length)
                    continue;
                if (!term.EndsWith(rule.KanaIn, StringComparison.Ordinal))
                    continue;

                string next = string.Concat(term.AsSpan(0, term.Length - rule.KanaIn.Length), rule.KanaOut);
                if (next.Length < 2 || !seen.Add(next))
                    continue;

                results.Add(next);
                queue.Enqueue((next, depth + 1));
            }
        }

        return results;
    }
}
