#:property Nullable=enable
#:property ImplicitUsings=enable
#:property PublishAot=false
#:property PublishTrimmed=false
#:package Microsoft.Data.Sqlite@8.0.11

using Microsoft.Data.Sqlite;

// 把合并词库按来源拆成「一个词典一个 db」。在仓库根目录执行:
//   dotnet run --file Module/JpDict/JpDict.Util/SplitDicts.cs

string sourcePath = Path.GetFullPath(args.Length > 0 ? args[0] : Path.Combine("Module", "JpDict", "data", "dict.db"));
string destDir = Path.GetFullPath(args.Length > 1 ? args[1] : "dicts");

if (!File.Exists(sourcePath))
{
    Console.Error.WriteLine($"数据库不存在: {sourcePath}");
    return 1;
}

Directory.CreateDirectory(destDir);

var jobs = new (string Id, string Source)[]
{
    ("wty-ja-zh", "wty-ja-zh"),
    ("jmdict-eng", "jmdict-eng-3.6.2")
};

using var source = new SqliteConnection($"Data Source={sourcePath};Mode=ReadOnly");
source.Open();

foreach (var (id, origin) in jobs)
{
    string dest = Path.Combine(destDir, id + ".db");
    if (File.Exists(dest))
        File.Delete(dest);

    Console.WriteLine($"拆分 {origin} -> {dest}");
    using var destConn = new SqliteConnection($"Data Source={dest}");
    destConn.Open();
    using (var pragma = destConn.CreateCommand())
    {
        pragma.CommandText = "PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA temp_store=MEMORY;";
        pragma.ExecuteNonQuery();
    }

    using (var schema = destConn.CreateCommand())
    {
        schema.CommandText = """
            CREATE TABLE entries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                expression TEXT NOT NULL,
                reading TEXT NOT NULL,
                pos TEXT NOT NULL,
                meanings_json TEXT NOT NULL,
                source TEXT NOT NULL
            );
            """;
        schema.ExecuteNonQuery();
    }

    using var tx = destConn.BeginTransaction();
    using var insert = destConn.CreateCommand();
    insert.Transaction = tx;
    insert.CommandText = """
        INSERT INTO entries (expression, reading, pos, meanings_json, source)
        VALUES ($expr, $reading, $pos, $meanings, $source);
        """;
    var pExpr = insert.Parameters.Add("$expr", SqliteType.Text);
    var pReading = insert.Parameters.Add("$reading", SqliteType.Text);
    var pPos = insert.Parameters.Add("$pos", SqliteType.Text);
    var pMeanings = insert.Parameters.Add("$meanings", SqliteType.Text);
    var pSource = insert.Parameters.Add("$source", SqliteType.Text);

    using var read = source.CreateCommand();
    read.CommandText = """
        SELECT expression, reading, pos, meanings_json, source
        FROM entries WHERE source = $source;
        """;
    read.Parameters.AddWithValue("$source", origin);

    int count = 0;
    using (var reader = read.ExecuteReader())
    {
        while (reader.Read())
        {
            pExpr.Value = reader.GetString(0);
            pReading.Value = reader.GetString(1);
            pPos.Value = reader.GetString(2);
            pMeanings.Value = reader.GetString(3);
            pSource.Value = reader.GetString(4);
            insert.ExecuteNonQuery();
            count++;
            if (count % 50000 == 0)
                Console.WriteLine($"  {count}…");
        }
    }

    tx.Commit();
    using (var index = destConn.CreateCommand())
    {
        index.CommandText = """
            CREATE INDEX idx_entries_expression ON entries(expression);
            CREATE INDEX idx_entries_reading ON entries(reading);
            """;
        index.ExecuteNonQuery();
    }

    Console.WriteLine($"  完成 {count} 条");
}

return 0;
