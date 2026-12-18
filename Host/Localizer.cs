using System.IO;
using System.Text;
using Microsoft.VisualBasic.FileIO;

namespace Viwer.Host;

internal static class Localizer
{
    public static readonly string[] Languages = ["zh-CN", "en", "ja"];

    private static readonly object Gate = new();
    private static Dictionary<string, Dictionary<string, string>>? _table;
    private static Dictionary<string, string> _currentDict = new(StringComparer.Ordinal);

    public static string Current { get; private set; } = "zh-CN";

    public static event Action? Changed;

    public static void Load(string? lang)
    {
        var target = Languages.Contains(lang, StringComparer.Ordinal) ? lang! : "zh-CN";

        lock (Gate)
        {
            EnsureParsed();
            var next = new Dictionary<string, string>(StringComparer.Ordinal);
            if (_table != null)
            {
                foreach (var (id, cols) in _table)
                {
                    if (cols.TryGetValue(target, out var val) && !string.IsNullOrEmpty(val))
                        next[id] = val;
                    else if (cols.TryGetValue("zh-CN", out var fallback) && !string.IsNullOrEmpty(fallback))
                        next[id] = fallback;
                    else
                        next[id] = id;
                }
            }
            Current = target;
            _currentDict = next;
        }

        Changed?.Invoke();
    }

    public static string T(string id)
    {
        if (string.IsNullOrEmpty(id))
            return "";

        lock (Gate)
        {
            return _currentDict.TryGetValue(id, out var value) ? value : id;
        }
    }

    public static string T(string id, params (string Key, object Value)[] vars)
    {
        var text = T(id);
        foreach (var (key, value) in vars)
        {
            text = text.Replace("{" + key + "}", Convert.ToString(value) ?? "", StringComparison.Ordinal);
        }
        return text;
    }

    public static Dictionary<string, string> Snapshot()
    {
        lock (Gate)
        {
            return new Dictionary<string, string>(_currentDict, StringComparer.Ordinal);
        }
    }

    private static void EnsureParsed()
    {
        if (_table != null)
            return;

        var result = new Dictionary<string, Dictionary<string, string>>(StringComparer.Ordinal);
        var path = Path.Combine(AppContext.BaseDirectory, "i18n", "strings.csv");
        if (!File.Exists(path))
        {
            _table = result;
            return;
        }

        try
        {
            using var parser = new TextFieldParser(path, Encoding.UTF8);
            parser.TextFieldType = FieldType.Delimited;
            parser.SetDelimiters(",");
            parser.HasFieldsEnclosedInQuotes = true;
            parser.TrimWhiteSpace = false;

            if (parser.EndOfData)
            {
                _table = result;
                return;
            }

            var headers = parser.ReadFields();
            if (headers == null || headers.Length == 0)
            {
                _table = result;
                return;
            }

            var idCol = Array.FindIndex(headers, h => string.Equals(h.Trim(), "id", StringComparison.OrdinalIgnoreCase));
            if (idCol < 0)
                idCol = 0;

            while (!parser.EndOfData)
            {
                var fields = parser.ReadFields();
                if (fields == null || fields.Length <= idCol)
                    continue;

                var id = fields[idCol].Trim();
                if (string.IsNullOrEmpty(id))
                    continue;

                var row = new Dictionary<string, string>(StringComparer.Ordinal);
                for (var i = 0; i < headers.Length && i < fields.Length; i++)
                {
                    if (i == idCol)
                        continue;
                    var colName = headers[i].Trim();
                    if (!string.IsNullOrEmpty(colName))
                        row[colName] = fields[i];
                }
                result[id] = row;
            }
        }
        catch
        {
            // Fall back to empty table so missing/corrupt CSV never crashes the app.
        }

        _table = result;
    }
}
