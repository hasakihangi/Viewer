using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Viewer.Host;

internal static class ThemeStore
{
    private static readonly object Gate = new();
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true
    };

    public static event Action<ThemeDefinition>? ThemeChanged;

    public static List<ThemeDefinition> LoadAll()
    {
        lock (Gate)
        {
            var map = new Dictionary<string, ThemeDefinition>(StringComparer.OrdinalIgnoreCase);
            LoadFromDirectory(AppPaths.BundledThemesDir, map, isUser: false);
            LoadFromDirectory(AppPaths.ThemesDir, map, isUser: true);

            var order = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase)
            {
                ["light"] = 0,
                ["gray"] = 1,
                ["dark"] = 2
            };

            return map.Values
                .OrderBy(t => order.TryGetValue(t.Id, out var idx) ? idx : 100)
                .ThenBy(t => t.Name, StringComparer.OrdinalIgnoreCase)
                .ToList();
        }
    }

    public static ThemeDefinition GetCurrent()
    {
        var savedId = SettingsStore.ReadTheme();
        var all = LoadAll();
        return all.FirstOrDefault(t => string.Equals(t.Id, savedId, StringComparison.OrdinalIgnoreCase))
            ?? all.FirstOrDefault(t => string.Equals(t.Id, "light", StringComparison.OrdinalIgnoreCase))
            ?? all.FirstOrDefault()
            ?? ThemeDefinition.FallbackLight();
    }

    public static string ListThemesJson()
    {
        var all = LoadAll();
        var current = GetCurrent();
        return JsonSerializer.Serialize(new
        {
            currentId = current.Id,
            themes = all
        }, JsonOptions);
    }

    public static string SetTheme(string? id)
    {
        var all = LoadAll();
        var target = all.FirstOrDefault(t => string.Equals(t.Id, id, StringComparison.OrdinalIgnoreCase));
        if (target == null)
            return JsonSerializer.Serialize(new { ok = false, reason = "not-found" }, JsonOptions);

        SettingsStore.SaveTheme(target.Id);
        ThemeChanged?.Invoke(target);
        return JsonSerializer.Serialize(new { ok = true, theme = target }, JsonOptions);
    }

    private static void LoadFromDirectory(string dir, Dictionary<string, ThemeDefinition> map, bool isUser)
    {
        if (!Directory.Exists(dir))
            return;

        foreach (var file in Directory.EnumerateFiles(dir, "*.json"))
        {
            try
            {
                var raw = File.ReadAllText(file);
                if (JsonNode.Parse(raw) is not JsonObject obj)
                    continue;

                var id = obj["id"]?.GetValue<string>()?.Trim();
                if (string.IsNullOrEmpty(id))
                    id = Path.GetFileNameWithoutExtension(file);
                if (string.IsNullOrEmpty(id))
                    continue;

                var name = obj["name"]?.GetValue<string>()?.Trim();
                if (string.IsNullOrEmpty(name))
                    name = id;

                var colorScheme = obj["colorScheme"]?.GetValue<string>()?.Trim();
                if (colorScheme is not ("light" or "dark"))
                    colorScheme = "light";

                var colors = new Dictionary<string, string>(StringComparer.Ordinal);
                if (obj["colors"] is JsonObject colorObj)
                {
                    foreach (var kv in colorObj)
                    {
                        var val = kv.Value?.GetValue<string>();
                        if (!string.IsNullOrWhiteSpace(kv.Key) && !string.IsNullOrWhiteSpace(val))
                            colors[kv.Key] = val.Trim();
                    }
                }

                var titleBar = new TitleBarTheme();
                if (obj["titleBar"] is JsonObject tb)
                {
                    titleBar.Background = tb["background"]?.GetValue<string>()?.Trim() ?? "";
                    titleBar.Border = tb["border"]?.GetValue<string>()?.Trim() ?? "";
                    titleBar.Foreground = tb["foreground"]?.GetValue<string>()?.Trim() ?? "";
                    titleBar.Divider = tb["divider"]?.GetValue<string>()?.Trim() ?? "";
                    titleBar.Hover = tb["hover"]?.GetValue<string>()?.Trim() ?? "";
                    titleBar.Pressed = tb["pressed"]?.GetValue<string>()?.Trim() ?? "";
                }

                var labels = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                if (obj["labels"] is JsonObject lblObj)
                {
                    foreach (var kv in lblObj)
                    {
                        var val = kv.Value?.GetValue<string>();
                        if (!string.IsNullOrWhiteSpace(kv.Key) && !string.IsNullOrWhiteSpace(val))
                            labels[kv.Key] = val.Trim();
                    }
                }

                map[id] = new ThemeDefinition
                {
                    Id = id,
                    Name = name,
                    Labels = labels,
                    ColorScheme = colorScheme,
                    IsUser = isUser,
                    SourcePath = file,
                    Colors = colors,
                    TitleBar = titleBar
                };
            }
            catch
            {
                // Skip malformed theme JSON files.
            }
        }
    }
    public static string BuildEarlyInitScript(ThemeDefinition theme)
    {
        var payload = JsonSerializer.Serialize(new
        {
            id = theme.Id,
            colorScheme = theme.ColorScheme,
            colors = theme.Colors
        }, JsonOptions);
        return $$"""
            (function(){
              try {
                var t = {{payload}};
                var r = document.documentElement;
                if (!r) return;
                if (t.colorScheme === 'dark' || t.colorScheme === 'light') {
                  r.style.colorScheme = t.colorScheme;
                  r.dataset.themeScheme = t.colorScheme;
                }
                if (t.id) r.dataset.theme = t.id;
                if (t.colors) {
                  for (var k in t.colors) {
                    if (k.indexOf('--') === 0 && typeof t.colors[k] === 'string') {
                      r.style.setProperty(k, t.colors[k]);
                    }
                  }
                }
              } catch (e) {}
            })();
            """;
    }
}

internal sealed class ThemeDefinition
{
    public string Id { get; set; } = "light";
    public string Name { get; set; } = "Light";
    public Dictionary<string, string> Labels { get; set; } = new();
    public string ColorScheme { get; set; } = "light";
    public bool IsUser { get; set; }
    public string SourcePath { get; set; } = "";
    public Dictionary<string, string> Colors { get; set; } = new();
    public TitleBarTheme TitleBar { get; set; } = new();

    public static ThemeDefinition FallbackLight() => new()
    {
        Id = "light",
        Name = "Light",
        ColorScheme = "light",
        TitleBar = new TitleBarTheme
        {
            Background = "#FFFFFF",
            Border = "#E6E8EC",
            Foreground = "#1C1D21",
            Divider = "#D8DCE3",
            Hover = "#0F000000",
            Pressed = "#1C000000"
        }
    };
}

internal sealed class TitleBarTheme
{
    public string Background { get; set; } = "#FFFFFF";
    public string Border { get; set; } = "#E6E8EC";
    public string Foreground { get; set; } = "#1C1D21";
    public string Divider { get; set; } = "#D8DCE3";
    public string Hover { get; set; } = "#0F000000";
    public string Pressed { get; set; } = "#1C000000";
}
