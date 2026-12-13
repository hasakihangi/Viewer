using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Windows;

namespace Viwer.Host;

internal static class SettingsStore
{
    private static readonly object Gate = new();
    private static readonly JsonSerializerOptions WriteOptions = new()
    {
        WriteIndented = true
    };

    public static string FilePath => AppPaths.SettingsFile;

    public static string LoadJson()
    {
        lock (Gate)
        {
            var root = TryRead();
            return root == null ? "" : root.ToJsonString(WriteOptions);
        }
    }

    public static void SaveFromPage(string json)
    {
        lock (Gate)
        {
            JsonObject incoming;
            try
            {
                incoming = JsonNode.Parse(string.IsNullOrWhiteSpace(json) ? "{}" : json) as JsonObject ?? new JsonObject();
            }
            catch
            {
                return;
            }

            var root = TryRead();
            if (root == null)
                return;

            Patch(root, incoming);
            Write(root);
        }
    }

    public static void RestoreWindow(Window window)
    {
        JsonObject? root;
        lock (Gate)
            root = TryRead();
        if (root == null || root["window"] is not JsonObject bounds)
            return;

        var width = ReadDouble(bounds, "width");
        var height = ReadDouble(bounds, "height");
        if (width < 200 || height < 200)
            return;

        window.WindowStartupLocation = WindowStartupLocation.Manual;
        window.Left = ReadDouble(bounds, "left");
        window.Top = ReadDouble(bounds, "top");
        window.Width = Math.Max(window.MinWidth, width);
        window.Height = Math.Max(window.MinHeight, height);

        var left = SystemParameters.VirtualScreenLeft;
        var top = SystemParameters.VirtualScreenTop;
        var right = left + SystemParameters.VirtualScreenWidth;
        var bottom = top + SystemParameters.VirtualScreenHeight;
        var visible = window.Left < right - 80
            && window.Top < bottom - 80
            && window.Left + 80 > left
            && window.Top + 40 > top;
        if (!visible)
        {
            window.WindowStartupLocation = WindowStartupLocation.CenterScreen;
            window.Width = 1100;
            window.Height = 720;
        }
        else if (ReadBool(bounds, "maximized") == true)
        {
            window.WindowState = WindowState.Maximized;
        }
    }

    public static void SaveWindow(Window window)
    {
        var source = window.WindowState == WindowState.Normal
            ? new Rect(window.Left, window.Top, window.Width, window.Height)
            : window.RestoreBounds;

        lock (Gate)
        {
            var root = TryRead();
            if (root == null)
                return;

            root["window"] = new JsonObject
            {
                ["left"] = source.Left,
                ["top"] = source.Top,
                ["width"] = Math.Max(960, source.Width),
                ["height"] = Math.Max(640, source.Height),
                ["maximized"] = window.WindowState == WindowState.Maximized
            };
            Write(root);
        }
    }

    private static void Patch(JsonObject root, JsonObject incoming)
    {
        if (TryDouble(incoming, "volume", out var volume) && volume >= 0 && volume <= 1)
            root["volume"] = volume;

        if (TryBool(incoming, "muted", out var muted))
            root["muted"] = muted;

        var playMode = ReadString(incoming, "playMode");
        if (playMode is "sequential" or "shuffle" or "single")
            root["playMode"] = playMode;

        if (TryBool(incoming, "showTranslation", out var showTranslation))
            root["showTranslation"] = showTranslation;

        if (incoming.ContainsKey("lastPictureDirectory"))
            root["lastPictureDirectory"] = ReadString(incoming, "lastPictureDirectory") ?? "";

        if (incoming["recentFolders"] is JsonArray recent)
            root["recentFolders"] = CleanFolders(recent);

        if (incoming.ContainsKey("mediaPlaylists"))
        {
            root["mediaPlaylists"] = CleanPlaylists(incoming["mediaPlaylists"] as JsonArray);
            root.Remove("playlists");
            root.Remove("videoPlaylists");
        }

        if (incoming["enabledDictionaries"] is JsonArray dictionaries)
            root["enabledDictionaries"] = CleanIds(dictionaries);

        if (incoming.ContainsKey("speechVoiceId"))
            root["speechVoiceId"] = ReadString(incoming, "speechVoiceId") ?? "";

        var lastKind = ReadString(incoming, "lastMediaKind");
        if (lastKind is "audio" or "video" or "")
            root["lastMediaKind"] = lastKind;

        if (incoming.ContainsKey("audioResume"))
            root["audioResume"] = CleanResume(incoming["audioResume"], video: false);

        if (incoming.ContainsKey("videoResume"))
            root["videoResume"] = CleanResume(incoming["videoResume"], video: true);

        if (incoming.ContainsKey("notepadRootDirectory"))
            root["notepadRootDirectory"] = ReadString(incoming, "notepadRootDirectory") ?? "";

        if (incoming.ContainsKey("notepadLastNotePath"))
            root["notepadLastNotePath"] = ReadString(incoming, "notepadLastNotePath") ?? "";
    }

    private static JsonArray CleanFolders(JsonArray recent)
    {
        var result = new JsonArray();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var item in recent)
        {
            string? path;
            try { path = item?.GetValue<string>(); }
            catch { path = null; }
            if (string.IsNullOrWhiteSpace(path) || !seen.Add(path))
                continue;
            result.Add(path);
            if (result.Count >= 8)
                break;
        }
        return result;
    }

    private static JsonArray CleanPlaylists(JsonArray? lists)
    {
        var result = new JsonArray();
        if (lists == null)
            return result;

        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var item in lists)
        {
            if (item is not JsonObject entry)
                continue;
            var folder = ReadString(entry, "folderPath");
            if (string.IsNullOrWhiteSpace(folder))
                continue;
            var kind = ReadString(entry, "kind") == "video" ? "video" : "audio";
            if (!seen.Add(kind + "\n" + folder))
                continue;
            var name = ReadString(entry, "name");
            if (string.IsNullOrWhiteSpace(name))
                name = PathUtil.DisplayName(folder);
            result.Add(new JsonObject
            {
                ["name"] = name.Trim(),
                ["folderPath"] = folder,
                ["kind"] = kind
            });
            if (result.Count >= 500)
                break;
        }
        return result;
    }

    private static JsonArray CleanIds(JsonArray ids)
    {
        var result = new JsonArray();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var item in ids)
        {
            string? id;
            try { id = item?.GetValue<string>(); }
            catch { id = null; }
            if (string.IsNullOrWhiteSpace(id) || !seen.Add(id))
                continue;
            result.Add(id.Trim());
            if (result.Count >= 32)
                break;
        }
        return result;
    }

    private static JsonNode? CleanResume(JsonNode? node, bool video)
    {
        if (node is null || node is JsonValue value && value.GetValueKind() == JsonValueKind.Null)
            return null;
        if (node is not JsonObject entry)
            return null;
        var path = ReadString(entry, "path");
        if (string.IsNullOrWhiteSpace(path))
            return null;
        var position = ReadDouble(entry, "positionMs");
        if (double.IsNaN(position) || double.IsInfinity(position) || position < 0)
            position = 0;
        var resume = new JsonObject
        {
            ["path"] = path,
            ["folderPath"] = ReadString(entry, "folderPath") ?? "",
            ["positionMs"] = position
        };
        if (video)
        {
            resume["subtitleKey"] = ReadString(entry, "subtitleKey");
            resume["secondarySubtitleKey"] = ReadString(entry, "secondarySubtitleKey");
        }
        return resume;
    }

    private static JsonObject? TryRead()
    {
        try
        {
            if (!File.Exists(FilePath))
                return new JsonObject();
            var text = File.ReadAllText(FilePath);
            if (string.IsNullOrWhiteSpace(text))
                return new JsonObject();
            if (JsonNode.Parse(text) is JsonObject obj)
                return obj;
        }
        catch
        {
            TryBackup();
            return null;
        }

        TryBackup();
        return null;
    }

    private static void TryBackup()
    {
        try
        {
            if (File.Exists(FilePath))
                File.Copy(FilePath, FilePath + ".bak", overwrite: true);
        }
        catch
        {
            // Keep the original file even if the backup cannot be written.
        }
    }

    private static void Write(JsonObject settings)
    {
        var directory = Path.GetDirectoryName(FilePath)!;
        Directory.CreateDirectory(directory);
        var temp = FilePath + ".tmp";
        File.WriteAllText(temp, settings.ToJsonString(WriteOptions));
        File.Move(temp, FilePath, overwrite: true);
    }

    private static string? ReadString(JsonObject obj, string key)
    {
        if (!obj.TryGetPropertyValue(key, out var node) || node is null)
            return null;
        try
        {
            return node.GetValue<string>();
        }
        catch
        {
            return null;
        }
    }

    private static double ReadDouble(JsonObject obj, string key)
    {
        return TryDouble(obj, key, out var value) ? value : 0;
    }

    private static bool? ReadBool(JsonObject obj, string key)
    {
        return TryBool(obj, key, out var value) ? value : null;
    }

    private static bool TryDouble(JsonObject obj, string key, out double value)
    {
        value = 0;
        if (!obj.TryGetPropertyValue(key, out var node) || node is not JsonValue raw)
            return false;
        if (raw.TryGetValue<double>(out value))
            return !double.IsNaN(value) && !double.IsInfinity(value);
        if (raw.TryGetValue<int>(out var whole))
        {
            value = whole;
            return true;
        }
        if (raw.TryGetValue<long>(out var big))
        {
            value = big;
            return true;
        }
        return false;
    }

    private static bool TryBool(JsonObject obj, string key, out bool value)
    {
        value = false;
        if (!obj.TryGetPropertyValue(key, out var node) || node is not JsonValue raw)
            return false;
        return raw.TryGetValue<bool>(out value);
    }
}
