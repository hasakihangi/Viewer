using System.Text;
using JpDict;

Console.InputEncoding = Encoding.UTF8;
Console.OutputEncoding = Encoding.UTF8;

string dbPath = ResolveDefaultDbPath();
using var store = new DictionaryStore(dbPath);
int seeded = SampleDictionary.SeedIfEmpty(store);
using var analyzer = new LyricAnalyzer(store);

string? activeSource = null;

if (args.Length > 0)
{
    RunSingleShot(args, store, analyzer);
    return;
}

Console.WriteLine("========================================");
Console.WriteLine("  JpDict 歌词分词 & 查词 命令行测试台");
Console.WriteLine("========================================");
Console.WriteLine($"词库路径: {store.DbPath}");
Console.WriteLine($"当前词条数: {store.CountEntries()}{(seeded > 0 ? $"（已自动写入 {seeded} 条演示词库）" : "")}");
Console.WriteLine("用法:");
Console.WriteLine("  直接输入日语歌词  -> 分词并列出可点击单词");
Console.WriteLine("  输入数字编号      -> 模拟点击对应单词，查看原型/假名/释义");
Console.WriteLine("  :demo             -> 测试示例歌词");
Console.WriteLine("  :tokens           -> 查看当前句子的全部分词明细");
Console.WriteLine("  :all              -> 切换是否允许点击词库未命中的实词");
Console.WriteLine("  :import <路径>    -> 导入 Yomitan (.zip) 或 jmdict-simplified (.json) 词库");
Console.WriteLine("  :file <路径>      -> 逐行检查 .lrc 或 .srt 文件（空行继续下一行，:back 返回）");
Console.WriteLine("  :dict             -> 列出词库来源，:dict <来源名> 切换（:dict all 使用全部）");
Console.WriteLine("  :q                -> 退出");
Console.WriteLine();

bool allowWithoutHit = false;
LyricAnalysis? current = null;

while (true)
{
    Console.Write(current is null ? "歌词> " : "歌词/编号> ");
    string? input = Console.ReadLine();
    if (input is null)
        break;

    input = input.Trim();
    if (input.Length == 0)
        continue;

    if (input is ":q" or "quit" or "exit")
        break;

    if (input == ":all")
    {
        allowWithoutHit = !allowWithoutHit;
        Console.WriteLine($"已切换模式: {(allowWithoutHit ? "所有实词均可点击（含词库未命中）" : "仅词库命中的实词可点击")}");
        if (current is not null)
        {
            current = analyzer.Analyze(current.OriginalText, allowWithoutHit, activeSource);
            PrintAnalysis(current);
        }
        continue;
    }

    if (input == ":tokens")
    {
        if (current is null)
            Console.WriteLine("还没有分析过歌词。");
        else
            PrintRawTokens(current);
        continue;
    }

    if (input == ":demo")
    {
        string[] demos =
        [
            "君の知らない物語",
            "夜に駆ける夢と涙",
            "切ない思い出を忘れられない"
        ];
        foreach (var demo in demos)
        {
            Console.WriteLine();
            current = analyzer.Analyze(demo, allowWithoutHit, activeSource);
            PrintAnalysis(current);
        }
        continue;
    }

    if (input.StartsWith(":import ", StringComparison.OrdinalIgnoreCase))
    {
        string path = input[":import ".Length..].Trim().Trim('"');
        ImportDictionary(store, path);
        continue;
    }

    if (input.StartsWith(":file ", StringComparison.OrdinalIgnoreCase))
    {
        string path = input[":file ".Length..].Trim().Trim('"');
        ReviewFile(path, analyzer, allowWithoutHit, () => activeSource);
        continue;
    }

    if (input.StartsWith(":dict", StringComparison.OrdinalIgnoreCase))
    {
        string arg = input.Length > 5 ? input[5..].Trim() : "";
        activeSource = SelectSource(store, arg, activeSource);
        continue;
    }

    if (current is not null && int.TryParse(input, out int clickId))
    {
        var token = current.ClickableTokens.FirstOrDefault(t => t.ClickId == clickId);
        if (token is null)
        {
            Console.WriteLine($"没有编号 [{clickId}] 的单词（当前范围: 1..{current.ClickableTokens.Count}）。");
        }
        else
        {
            PrintTokenDetail(token);
        }
        continue;
    }

    current = analyzer.Analyze(input, allowWithoutHit, activeSource);
    PrintAnalysis(current);
}

static void RunSingleShot(string[] args, DictionaryStore store, LyricAnalyzer analyzer)
{
    string? source = null;
    for (int i = 0; i < args.Length; i++)
    {
        if (args[i] == "--dict" && i + 1 < args.Length)
            source = args[++i] == "all" ? null : args[i];
    }

    for (int i = 0; i < args.Length; i++)
    {
        if (args[i] == "--import" && i + 1 < args.Length)
        {
            ImportDictionary(store, args[++i]);
        }
        else if (args[i] == "--line" && i + 1 < args.Length)
        {
            bool allowAll = args.Contains("--all");
            var analysis = analyzer.Analyze(args[++i], allowAll, source);
            PrintAnalysis(analysis);
            foreach (var tok in analysis.ClickableTokens)
                PrintTokenDetail(tok);
        }
        else if (args[i] == "--file" && i + 1 < args.Length)
        {
            bool allowAll = args.Contains("--all");
            string path = args[++i];
            if (args.Contains("--auto"))
                DumpFile(path, analyzer, allowAll, source);
            else
                ReviewFile(path, analyzer, allowAll, () => source);
        }
    }
}

static void DumpFile(string path, LyricAnalyzer analyzer, bool allowWithoutHit, string? source)
{
    if (!File.Exists(path))
    {
        Console.WriteLine($"文件不存在: {path}");
        return;
    }

    var lines = SubtitleFile.Read(path);
    Console.WriteLine($"文件: {path}");
    Console.WriteLine($"词库: {source ?? "全部"}    共 {lines.Count} 行");

    int withHits = 0;
    foreach (var line in lines)
    {
        var analysis = analyzer.Analyze(line.Text, allowWithoutHit, source);
        if (analysis.ClickableTokens.Count > 0)
            withHits++;
        Console.WriteLine();
        Console.WriteLine($"[{line.Number,3}] {line.Timestamp}  {line.Text}");
        PrintAnalysis(analysis);
    }

    Console.WriteLine();
    Console.WriteLine($"汇总: {withHits}/{lines.Count} 行匹配到可点击单词。");
}

static void ReviewFile(string path, LyricAnalyzer analyzer, bool allowWithoutHit, Func<string?> sourceProvider)
{
    if (!File.Exists(path))
    {
        Console.WriteLine($"文件不存在: {path}");
        return;
    }

    IReadOnlyList<SubtitleLine> lines;
    try
    {
        lines = SubtitleFile.Read(path);
    }
    catch (Exception ex)
    {
        Console.WriteLine($"读取失败: {ex.Message}");
        return;
    }

    if (lines.Count == 0)
    {
        Console.WriteLine("文件里没有可分析的行。");
        return;
    }

    Console.WriteLine($"文件: {path}");
    Console.WriteLine($"共 {lines.Count} 行。空行进入下一行，输入编号查看单词，:back 返回主界面。");

    for (int i = 0; i < lines.Count; i++)
    {
        var line = lines[i];
        Console.WriteLine();
        Console.WriteLine($"==== 第 {i + 1}/{lines.Count} 行  {line.Timestamp} ====");
        var analysis = analyzer.Analyze(line.Text, allowWithoutHit, sourceProvider());
        PrintAnalysis(analysis);

        while (true)
        {
            Console.Write($"行 {i + 1}> ");
            string? input = Console.ReadLine();
            if (input is null)
                return;
            input = input.Trim();

            if (input.Length == 0)
                break;
            if (input is ":back" or ":q")
                return;
            if (int.TryParse(input, out int clickId))
            {
                var token = analysis.ClickableTokens.FirstOrDefault(t => t.ClickId == clickId);
                Console.WriteLine(token is null
                    ? $"没有编号 [{clickId}] 的单词（当前范围: 1..{analysis.ClickableTokens.Count}）。"
                    : "");
                if (token is not null)
                    PrintTokenDetail(token);
                continue;
            }

            Console.WriteLine("空行继续下一行，数字查看单词，:back 返回。");
        }
    }

    Console.WriteLine("文件检查完毕。");
}

static string? SelectSource(DictionaryStore store, string arg, string? current)
{
    var sources = store.ListSources();
    if (arg.Length == 0)
    {
        Console.WriteLine($"当前词库: {current ?? "全部"}");
        Console.WriteLine("可用来源:");
        foreach (var s in sources)
            Console.WriteLine($"  {s}");
        return current;
    }

    if (arg.Equals("all", StringComparison.OrdinalIgnoreCase))
    {
        Console.WriteLine("已切换为使用全部词库。");
        return null;
    }

    Console.WriteLine($"已切换词库来源: {arg}");
    return arg;
}

static void PrintAnalysis(LyricAnalysis analysis)
{
    Console.WriteLine($"原句: {analysis.OriginalText}");
    Console.Write("分词: ");
    foreach (var t in analysis.Tokens)
    {
        if (t.Clickable && t.ClickId is int id)
        {
            string baseHint = t.Surface != t.BaseForm ? $"→{t.BaseForm}" : "";
            Console.Write($"[{id}:{t.Surface}{baseHint}]");
        }
        else
        {
            Console.Write(t.Surface);
        }
    }
    Console.WriteLine();
    Console.WriteLine($"可点击单词数: {analysis.ClickableTokens.Count} / 总分词数: {analysis.Tokens.Count}");
    if (analysis.ClickableTokens.Count > 0)
        Console.WriteLine("提示: 输入编号（如 1）可查看对应单词的原型、假名与释义。");
}

static void PrintTokenDetail(LyricToken token)
{
    Console.WriteLine("----------------------------------------");
    Console.WriteLine($"  [{token.ClickId}] 表层形: {token.Surface}");
    Console.WriteLine($"      原型:   {token.BaseForm}");
    Console.WriteLine($"      假名:   {(string.IsNullOrEmpty(token.ReadingHiragana) ? "(未知)" : token.ReadingHiragana)}");
    Console.WriteLine($"      词性:   {token.PartOfSpeech}{(string.IsNullOrEmpty(token.SubPartOfSpeech) || token.SubPartOfSpeech == "*" ? "" : $" ({token.SubPartOfSpeech})")}");
    Console.WriteLine($"      位置:   {token.Start}..{token.Start + token.Length}");

    if (token.Entries.Count == 0)
    {
        Console.WriteLine("      释义:   (词库中未找到，可先用 :import 导入完整词库)");
    }
    else
    {
        Console.WriteLine("      释义:");
        foreach (var entry in token.Entries)
        {
            string header = $"{entry.Expression}";
            if (!string.IsNullOrEmpty(entry.Reading) && entry.Reading != entry.Expression)
                header += $"【{entry.Reading}】";
            if (!string.IsNullOrEmpty(entry.PartOfSpeech))
                header += $" [{entry.PartOfSpeech}]";
            Console.WriteLine($"        • {header} ({entry.Source})");
            for (int i = 0; i < entry.Meanings.Count; i++)
            {
                Console.WriteLine($"          {i + 1}. {entry.Meanings[i]}");
            }
        }
    }
    Console.WriteLine("----------------------------------------");
}

static void PrintRawTokens(LyricAnalysis analysis)
{
    Console.WriteLine("Idx | 表层形 | 原型 | 读音(平假名) | 词性 | 位置 | 可点击");
    foreach (var t in analysis.Tokens)
    {
        Console.WriteLine($"{t.Index,3} | {t.Surface} | {t.BaseForm} | {t.ReadingHiragana} | {t.PartOfSpeech}/{t.SubPartOfSpeech} | {t.Start}..{t.Start + t.Length} | {(t.Clickable ? $"是(#{t.ClickId})" : "否")}");
    }
}

static bool IsYomitanZip(string path)
{
    if (!path.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
        return false;
    using var archive = System.IO.Compression.ZipFile.OpenRead(path);
    return archive.Entries.Any(e =>
        e.Name.StartsWith("term_bank_", StringComparison.OrdinalIgnoreCase));
}

static void ImportDictionary(DictionaryStore store, string path)
{
    if (!File.Exists(path))
    {
        Console.WriteLine($"文件不存在: {path}");
        return;
    }

    try
    {
        Console.WriteLine($"正在导入: {path} ...");
        int imported;
        if (IsYomitanZip(path))
            imported = store.ImportYomitanZip(path);
        else if (path.EndsWith(".json", StringComparison.OrdinalIgnoreCase)
                 || path.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
            imported = store.ImportJmDictSimplifiedJson(path);
        else
        {
            Console.WriteLine("暂仅支持 Yomitan (.zip) 或 jmdict-simplified (.json / .json.zip) 文件。");
            return;
        }

        Console.WriteLine($"导入完成！新增 {imported} 条，当前词库总计 {store.CountEntries()} 条。");
    }
    catch (Exception ex)
    {
        Console.WriteLine($"导入失败: {ex.GetType().Name}: {ex.Message}");
    }
}

static string ResolveDefaultDbPath()
{
    // Prefer Module/JpDict/data/dict.db when dotnet run is started from the repo root.
    string cwd = Directory.GetCurrentDirectory();
    string candidate = Path.Combine(cwd, "Module", "JpDict", "data", "dict.db");
    if (Directory.Exists(Path.Combine(cwd, "Module", "JpDict")))
        return candidate;

    return Path.Combine(AppContext.BaseDirectory, "data", "dict.db");
}
