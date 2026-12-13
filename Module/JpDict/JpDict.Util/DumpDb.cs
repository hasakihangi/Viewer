#:property Nullable=enable
#:property ImplicitUsings=enable
#:property PublishAot=false
#:property PublishTrimmed=false
#:package Microsoft.Data.Sqlite@8.0.11

using System.Text.Json;
using Microsoft.Data.Sqlite;

// 查看词库数据库内容的单文件脚本。在仓库根目录执行:
//   dotnet run --file Module/JpDict/JpDict.Util/DumpDb.cs -- [db路径] [起始条目] [条数] [来源名]
//
// 例:
//   dotnet run --file Module/JpDict/JpDict.Util/DumpDb.cs -- Module/JpDict/data/dict.db 1 20
//   dotnet run --file Module/JpDict/JpDict.Util/DumpDb.cs -- Module/JpDict/data/dict.db 1000 10 wty-ja-zh
//
// 条目编号从 1 开始，对应表里的自增 id 区间 [起始, 起始+条数)。
// 省略参数时默认: db=Module/JpDict/data/dict.db, 起始=1, 条数=20, 来源=全部。

string dbPath = args.Length > 0 ? args[0] : Path.Combine("Module", "JpDict", "data", "dict.db");
int start = args.Length > 1 && int.TryParse(args[1], out int s) ? Math.Max(1, s) : 1;
int count = args.Length > 2 && int.TryParse(args[2], out int c) ? Math.Clamp(c, 1, 1000) : 20;
string? source = args.Length > 3 ? args[3] : null;

if (!File.Exists(dbPath))
{
    Console.Error.WriteLine($"数据库不存在: {Path.GetFullPath(dbPath)}");
    return 1;
}

Console.OutputEncoding = System.Text.Encoding.UTF8;

using var conn = new SqliteConnection($"Data Source={Path.GetFullPath(dbPath)};Mode=ReadOnly");
conn.Open();

using (var summary = conn.CreateCommand())
{
    summary.CommandText = "SELECT source, COUNT(*) FROM entries GROUP BY source ORDER BY source;";
    using var reader = summary.ExecuteReader();
    Console.WriteLine($"数据库: {Path.GetFullPath(dbPath)}");
    Console.WriteLine("来源统计:");
    while (reader.Read())
        Console.WriteLine($"  {reader.GetString(0),-24} {reader.GetInt64(1),10} 条");
}

Console.WriteLine($"显示 id {start}..{start + count - 1}{(source is null ? "" : $"（仅来源 {source}）")}");
Console.WriteLine(new string('-', 72));

using var cmd = conn.CreateCommand();
cmd.CommandText = source is null
    ? """
      SELECT id, expression, reading, pos, meanings_json, source
      FROM entries WHERE id >= $start AND id < $end ORDER BY id;
      """
    : """
      SELECT id, expression, reading, pos, meanings_json, source
      FROM entries WHERE id >= $start AND id < $end AND source = $source ORDER BY id;
      """;
cmd.Parameters.AddWithValue("$start", start);
cmd.Parameters.AddWithValue("$end", start + count);
if (source is not null)
    cmd.Parameters.AddWithValue("$source", source);

int shown = 0;
using (var reader = cmd.ExecuteReader())
{
    while (reader.Read())
    {
        var meanings = JsonSerializer.Deserialize<List<string>>(reader.GetString(4)) ?? [];
        Console.WriteLine($"[{reader.GetInt64(0)}] {reader.GetString(1)}【{reader.GetString(2)}】 {reader.GetString(3)}  ({reader.GetString(5)})");
        foreach (var meaning in meanings.Take(3))
            Console.WriteLine($"    {meaning}");
        shown++;
    }
}

Console.WriteLine(new string('-', 72));
Console.WriteLine($"共显示 {shown} 条。");
return 0;
