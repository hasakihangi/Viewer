namespace JpDict;

/// <summary>
/// Built-in tiny seed dictionary so the CLI works out of the box before importing a full dictionary.
/// </summary>
public static class SampleDictionary
{
    public const string SourceName = "sample-seed";

    public static IReadOnlyList<WordEntry> Entries { get; } =
    [
        new("君", "きみ", "代名詞", ["你（亲密称呼）"], SourceName),
        new("僕", "ぼく", "代名詞", ["我（男性常用，歌词中通用）"], SourceName),
        new("私", "わたし", "代名詞", ["我"], SourceName),
        new("知る", "しる", "動詞", ["知道，了解，认识", "懂得，明白"], SourceName),
        new("物語", "ものがたり", "名詞", ["故事，传说", "物语"], SourceName),
        new("夜", "よる", "名詞", ["夜晚，黑夜"], SourceName),
        new("駆ける", "かける", "動詞", ["奔跑，疾驰"], SourceName),
        new("走る", "はしる", "動詞", ["跑，奔跑", "行驶"], SourceName),
        new("夢", "ゆめ", "名詞", ["梦，梦境", "梦想，理想"], SourceName),
        new("涙", "なみだ", "名詞", ["眼泪，泪水"], SourceName),
        new("心", "こころ", "名詞", ["心，内心，心情"], SourceName),
        new("世界", "せかい", "名詞", ["世界"], SourceName),
        new("好き", "すき", "形容動詞", ["喜欢，喜爱"], SourceName),
        new("忘れる", "わすれる", "動詞", ["忘记，忘却"], SourceName),
        new("届く", "とどく", "動詞", ["到达，送到", "传达，传到"], SourceName),
        new("光", "ひかり", "名詞", ["光，光芒", "希望"], SourceName),
        new("空", "そら", "名詞", ["天空"], SourceName),
        new("風", "かぜ", "名詞", ["风"], SourceName),
        new("愛", "あい", "名詞", ["爱，爱情"], SourceName),
        new("歌", "うた", "名詞", ["歌，歌曲"], SourceName),
        new("声", "こえ", "名詞", ["声音，嗓音"], SourceName),
        new("今", "いま", "名詞", ["现在，此刻"], SourceName),
        new("明日", "あした", "名詞", ["明天"], SourceName),
        new("永遠", "えいえん", "名詞", ["永远，永恒"], SourceName),
        new("切ない", "せつない", "形容詞", ["苦闷的，难受的，令人揪心的"], SourceName),
        new("綺麗", "きれい", "形容動詞", ["漂亮，美丽", "干净，整洁"], SourceName),
        new("探す", "さがす", "動詞", ["寻找，搜寻"], SourceName),
        new("笑う", "わらう", "動詞", ["笑，微笑"], SourceName),
        new("泣く", "なく", "動詞", ["哭，哭泣"], SourceName),
        new("歩く", "あるく", "動詞", ["走，步行"], SourceName),
        new("止まる", "とまる", "動詞", ["停止，停下"], SourceName),
        new("変わる", "かわる", "動詞", ["变化，改变"], SourceName),
        new("終わる", "おわる", "動詞", ["结束，完结"], SourceName),
        new("始まる", "はじまる", "動詞", ["开始"], SourceName),
        new("季節", "きせつ", "名詞", ["季节"], SourceName),
        new("思い出", "おもいで", "名詞", ["回忆，往事"], SourceName),
        new("星", "ほし", "名詞", ["星星，星辰"], SourceName),
        new("花", "はな", "名詞", ["花，花朵"], SourceName),
        new("雨", "あめ", "名詞", ["雨"], SourceName),
        new("夏", "なつ", "名詞", ["夏天，夏季"], SourceName),
        new("冬", "ふゆ", "名詞", ["冬天，冬季"], SourceName),
        new("春", "はる", "名詞", ["春天，春季"], SourceName),
        new("秋", "あき", "名詞", ["秋天，秋季"], SourceName),
        new("言葉", "ことば", "名詞", ["话语，言语，词汇"], SourceName),
        new("約束", "やくそく", "名詞", ["约定，承诺"], SourceName),
        new("奇跡", "きせき", "名詞", ["奇迹"], SourceName),
        new("秘密", "ひみつ", "名詞", ["秘密"], SourceName),
        new("ずっと", "ずっと", "副詞", ["一直，始终", "……得多"], SourceName),
        new("きっと", "きっと", "副詞", ["一定，必定"], SourceName),
        new("もう一度", "もういちど", "副詞", ["再一次"], SourceName),
    ];

    public static int SeedIfEmpty(DictionaryStore store)
    {
        if (store.CountEntries() > 0)
            return 0;
        return store.InsertBatch(Entries);
    }
}
