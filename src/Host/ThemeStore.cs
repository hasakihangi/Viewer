using System.Globalization;
using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Windows.Media;

namespace Viewer.Host;

internal static class ThemeStore
{
    private static readonly object Gate = new();
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true
    };

    private static readonly HashSet<string> MetaKeys = new(StringComparer.OrdinalIgnoreCase)
    {
        "id", "name", "labels", "colorScheme", "mermaidTheme"
    };

    private static readonly HashSet<string> ValidMermaidThemes = new(StringComparer.OrdinalIgnoreCase)
    {
        "default", "dark", "forest", "neutral", "base"
    };

    private static readonly Dictionary<string, string> SemanticToCssVar = new(StringComparer.OrdinalIgnoreCase)
    {
        // surfaces
        ["surfaces.background"] = "--bg",
        ["surfaces.surface"] = "--surface",
        ["surfaces.surfaceSubtle"] = "--surface-subtle",
        ["surfaces.line"] = "--line",
        ["surfaces.lineStrong"] = "--line-strong",

        // sidebar
        ["sidebar.background"] = "--sidebar",
        ["sidebar.text"] = "--sidebar-text",
        ["sidebar.treeGuide"] = "--tree-guide",

        // editor
        ["editor.text"] = "--text",
        ["editor.mutedText"] = "--muted",
        ["editor.fontFamily"] = "--font-family",
        ["editor.codeFontFamily"] = "--code-font-family",
        ["editor.fontSize"] = "--editor-font-size",
        ["editor.lineHeight"] = "--editor-line-height",
        ["editor.paragraphSpacing"] = "--editor-paragraph-spacing",
        ["editor.letterSpacing"] = "--editor-letter-spacing",
        ["editor.tabWidth"] = "--tab-w",
        ["editor.codeBackground"] = "--code-bg",
        ["editor.codeBorder"] = "--code-border",
        ["editor.indentGuide"] = "--indent-guide",

        // interactive
        ["interactive.accent"] = "--accent",
        ["interactive.accentHover"] = "--accent-hover",
        ["interactive.danger"] = "--danger",
        ["interactive.select"] = "--select",
        ["interactive.hover"] = "--hover",
        ["interactive.active"] = "--active",
        ["interactive.dragover"] = "--dragover",

        // overlay
        ["overlay.paletteBackground"] = "--palette-bg",
        ["overlay.paletteBorder"] = "--palette-border",
        ["overlay.paletteActive"] = "--palette-active",
        ["overlay.backdrop"] = "--backdrop",
        ["overlay.shadow"] = "--shadow"
    };

    private static readonly Regex RgbaRegex = new(
        @"^rgba?\(\s*([0-9]+(?:\.[0-9]+)?)\s*,\s*([0-9]+(?:\.[0-9]+)?)\s*,\s*([0-9]+(?:\.[0-9]+)?)(?:\s*,\s*([0-9]+(?:\.[0-9]+)?))?\s*\)$",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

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

    public static SolidColorBrush ParseBrush(string? value, string fallback)
    {
        if (TryParseColor(value, out var parsed))
        {
            var brush = new SolidColorBrush(parsed);
            brush.Freeze();
            return brush;
        }

        if (TryParseColor(fallback, out var fb))
        {
            var fbBrush = new SolidColorBrush(fb);
            fbBrush.Freeze();
            return fbBrush;
        }

        return Brushes.Transparent;
    }

    private static bool TryParseColor(string? value, out Color color)
    {
        color = default;
        if (string.IsNullOrWhiteSpace(value))
            return false;

        var trimmed = value.Trim();
        var match = RgbaRegex.Match(trimmed);
        if (match.Success)
        {
            if (double.TryParse(match.Groups[1].Value, NumberStyles.Float, CultureInfo.InvariantCulture, out var r)
                && double.TryParse(match.Groups[2].Value, NumberStyles.Float, CultureInfo.InvariantCulture, out var g)
                && double.TryParse(match.Groups[3].Value, NumberStyles.Float, CultureInfo.InvariantCulture, out var b))
            {
                var a = 1.0;
                if (match.Groups[4].Success
                    && !double.TryParse(match.Groups[4].Value, NumberStyles.Float, CultureInfo.InvariantCulture, out a))
                {
                    return false;
                }

                color = Color.FromArgb(
                    (byte)Math.Clamp((int)Math.Round(a * 255.0), 0, 255),
                    (byte)Math.Clamp((int)Math.Round(r), 0, 255),
                    (byte)Math.Clamp((int)Math.Round(g), 0, 255),
                    (byte)Math.Clamp((int)Math.Round(b), 0, 255));
                return true;
            }
            return false;
        }

        try
        {
            var converted = ColorConverter.ConvertFromString(trimmed);
            if (converted is Color c)
            {
                color = c;
                return true;
            }
        }
        catch
        {
            // Fall through.
        }

        return false;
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

                var rawMermaidTheme = obj["mermaidTheme"]?.GetValue<string>()?.Trim()?.ToLowerInvariant();
                var mermaidTheme = rawMermaidTheme != null && ValidMermaidThemes.Contains(rawMermaidTheme)
                    ? rawMermaidTheme
                    : (colorScheme == "dark" ? "dark" : "default");

                var sections = new Dictionary<string, Dictionary<string, string>>(StringComparer.Ordinal);
                var cssVars = new Dictionary<string, string>(StringComparer.Ordinal);
                var titleBar = new TitleBarTheme();

                foreach (var topKv in obj)
                {
                    if (MetaKeys.Contains(topKv.Key) || topKv.Value is not JsonObject sectionObj)
                        continue;

                    var entries = new Dictionary<string, string>(StringComparer.Ordinal);
                    foreach (var kv in sectionObj)
                    {
                        if (string.IsNullOrWhiteSpace(kv.Key))
                            continue;
                        var val = ReadScalarString(kv.Value);
                        if (string.IsNullOrWhiteSpace(val))
                            continue;

                        entries[kv.Key] = val;

                        if (string.Equals(topKv.Key, "titleBar", StringComparison.OrdinalIgnoreCase))
                        {
                            AssignTitleBarField(titleBar, kv.Key, val);
                        }
                        else if (kv.Key.StartsWith("--", StringComparison.Ordinal))
                        {
                            // Backward compatibility for legacy custom themes using raw CSS variable keys.
                            cssVars[kv.Key] = val;
                        }
                        else if (SemanticToCssVar.TryGetValue($"{topKv.Key}.{kv.Key}", out var cssVarName))
                        {
                            cssVars[cssVarName] = val;
                        }
                    }

                    if (entries.Count > 0)
                        sections[topKv.Key] = entries;
                }

                map[id] = new ThemeDefinition
                {
                    Id = id,
                    Name = name,
                    ColorScheme = colorScheme,
                    MermaidTheme = mermaidTheme,
                    IsUser = isUser,
                    SourcePath = file,
                    Sections = sections,
                    CssVars = cssVars,
                    TitleBar = titleBar
                };
            }
            catch
            {
                // Skip malformed theme JSON files.
            }
        }
    }

    private static string? ReadScalarString(JsonNode? node)
    {
        if (node is not JsonValue jv)
            return null;
        if (jv.TryGetValue<string>(out var str))
            return str.Trim();
        return jv.ToJsonString().Trim();
    }

    private static void AssignTitleBarField(TitleBarTheme tb, string key, string value)
    {
        switch (key.ToLowerInvariant())
        {
            case "background": tb.Background = value; break;
            case "border": tb.Border = value; break;
            case "foreground": tb.Foreground = value; break;
            case "divider": tb.Divider = value; break;
            case "hover": tb.Hover = value; break;
            case "pressed": tb.Pressed = value; break;
        }
    }

    public static string BuildEarlyInitScript(ThemeDefinition theme)
    {
        var payload = JsonSerializer.Serialize(new
        {
            id = theme.Id,
            colorScheme = theme.ColorScheme,
            mermaidTheme = theme.MermaidTheme,
            cssVars = theme.CssVars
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
                if (t.mermaidTheme) r.dataset.mermaidTheme = t.mermaidTheme;
                if (t.id) r.dataset.theme = t.id;
                if (t.cssVars) {
                  for (var k in t.cssVars) {
                    if (k.indexOf('--') === 0 && typeof t.cssVars[k] === 'string') {
                      r.style.setProperty(k, t.cssVars[k]);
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
    public string ColorScheme { get; set; } = "light";
    public string MermaidTheme { get; set; } = "default";
    public bool IsUser { get; set; }
    public string SourcePath { get; set; } = "";
    public Dictionary<string, Dictionary<string, string>> Sections { get; set; } = new();
    public Dictionary<string, string> CssVars { get; set; } = new();
    public TitleBarTheme TitleBar { get; set; } = new();

    public string GetCssVar(string varName, string fallback)
    {
        return CssVars.TryGetValue(varName, out var val) && !string.IsNullOrWhiteSpace(val)
            ? val
            : fallback;
    }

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
            Hover = "rgba(0, 0, 0, 0.06)",
            Pressed = "rgba(0, 0, 0, 0.11)"
        }
    };
}

internal sealed class TitleBarTheme
{
    public string Background { get; set; } = "#FFFFFF";
    public string Border { get; set; } = "#E6E8EC";
    public string Foreground { get; set; } = "#1C1D21";
    public string Divider { get; set; } = "#D8DCE3";
    public string Hover { get; set; } = "rgba(0, 0, 0, 0.06)";
    public string Pressed { get; set; } = "rgba(0, 0, 0, 0.11)";
}
