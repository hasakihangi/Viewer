using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization.Metadata;
using System.Windows;

namespace Viewer.Host;

internal sealed record SavedQuickNoteWindow(
    double Left,
    double Top,
    double Width,
    double Height);

internal sealed record SavedNotepadWindow(
    string RootDir,
    List<string> Tabs,
    string ActivePath,
    double Left,
    double Top,
    double Width,
    double Height,
    bool Maximized,
    bool Topmost,
    string SidebarSide,
    bool SidebarHidden);

internal static class SettingsStore
{
    private static readonly object Gate = new();
    private static readonly JsonSerializerOptions WriteOptions = new()
    {
        WriteIndented = true,
        TypeInfoResolver = new DefaultJsonTypeInfoResolver()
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

    public static void ApplyWindowBounds(
        Window window,
        double left,
        double top,
        double width,
        double height,
        bool maximized,
        double fallbackWidth,
        double fallbackHeight)
    {
        if (double.IsNaN(width) || double.IsInfinity(width) || double.IsNaN(height) || double.IsInfinity(height))
            return;
        if (width < 200 || height < 200)
            return;

        window.WindowStartupLocation = WindowStartupLocation.Manual;
        window.Left = double.IsNaN(left) || double.IsInfinity(left) ? 0 : left;
        window.Top = double.IsNaN(top) || double.IsInfinity(top) ? 0 : top;
        window.Width = Math.Max(window.MinWidth, width);
        window.Height = Math.Max(window.MinHeight, height);

        var vLeft = SystemParameters.VirtualScreenLeft;
        var vTop = SystemParameters.VirtualScreenTop;
        var vRight = vLeft + SystemParameters.VirtualScreenWidth;
        var vBottom = vTop + SystemParameters.VirtualScreenHeight;
        var visible = window.Left < vRight - 80
            && window.Top < vBottom - 80
            && window.Left + 80 > vLeft
            && window.Top + 40 > vTop;
        if (!visible)
        {
            window.WindowStartupLocation = WindowStartupLocation.CenterScreen;
            window.Width = Math.Max(window.MinWidth, fallbackWidth);
            window.Height = Math.Max(window.MinHeight, fallbackHeight);
        }
        else if (maximized)
        {
            window.WindowState = WindowState.Maximized;
        }
    }

    public static void RestoreWindow(Window window)
    {
        JsonObject? root;
        lock (Gate)
            root = TryRead();
        if (root == null || root["window"] is not JsonObject bounds)
            return;

        ApplyWindowBounds(
            window,
            ReadDouble(bounds, "left"),
            ReadDouble(bounds, "top"),
            ReadDouble(bounds, "width"),
            ReadDouble(bounds, "height"),
            ReadBool(bounds, "maximized") == true,
            fallbackWidth: 1100,
            fallbackHeight: 720);
    }

    public static List<SavedNotepadWindow> ReadNotepadWindows()
    {
        var result = new List<SavedNotepadWindow>();
        lock (Gate)
        {
            var root = TryRead();
            if (root?["notepadWindows"] is not JsonArray arr)
                return result;

            foreach (var item in arr)
            {
                if (item is not JsonObject obj)
                    continue;
                var rootDir = ReadString(obj, "rootDir") ?? "";
                if (string.IsNullOrWhiteSpace(rootDir))
                    continue;

                var tabs = new List<string>();
                if (obj["tabs"] is JsonArray tabsArr)
                {
                    foreach (var tabNode in CleanStringList(tabsArr, 100))
                    {
                        if (tabNode != null)
                        {
                            try { tabs.Add(tabNode.GetValue<string>()); }
                            catch { }
                        }
                    }
                }
                if (tabs.Count == 0)
                    continue;

                var activePath = ReadString(obj, "activePath") ?? "";
                var sidebarSide = ReadString(obj, "sidebarSide") == "right" ? "right" : "left";
                result.Add(new SavedNotepadWindow(
                    RootDir: rootDir,
                    Tabs: tabs,
                    ActivePath: activePath,
                    Left: ReadDouble(obj, "left"),
                    Top: ReadDouble(obj, "top"),
                    Width: ReadDouble(obj, "width"),
                    Height: ReadDouble(obj, "height"),
                    Maximized: ReadBool(obj, "maximized") == true,
                    Topmost: ReadBool(obj, "topmost") == true,
                    SidebarSide: sidebarSide,
                    SidebarHidden: ReadBool(obj, "sidebarHidden") == true));
                if (result.Count >= 32)
                    break;
            }
        }
        return result;
    }

    public static void SaveNotepadWindows(IReadOnlyList<SavedNotepadWindow> windows)
    {
        var arr = new JsonArray();
        if (windows != null)
        {
            foreach (var win in windows)
            {
                if (string.IsNullOrWhiteSpace(win.RootDir) || win.Tabs == null || win.Tabs.Count == 0)
                    continue;
                var tabsArr = new JsonArray();
                foreach (var tab in win.Tabs)
                {
                    if (!string.IsNullOrWhiteSpace(tab))
                        tabsArr.Add(tab);
                }
                if (tabsArr.Count == 0)
                    continue;

                arr.Add(new JsonObject
                {
                    ["rootDir"] = win.RootDir,
                    ["tabs"] = tabsArr,
                    ["activePath"] = win.ActivePath ?? "",
                    ["left"] = double.IsNaN(win.Left) || double.IsInfinity(win.Left) ? 0 : win.Left,
                    ["top"] = double.IsNaN(win.Top) || double.IsInfinity(win.Top) ? 0 : win.Top,
                    ["width"] = Math.Max(420, double.IsNaN(win.Width) || double.IsInfinity(win.Width) ? 860 : win.Width),
                    ["height"] = Math.Max(320, double.IsNaN(win.Height) || double.IsInfinity(win.Height) ? 620 : win.Height),
                    ["maximized"] = win.Maximized,
                    ["topmost"] = win.Topmost,
                    ["sidebarSide"] = win.SidebarSide == "right" ? "right" : "left",
                    ["sidebarHidden"] = win.SidebarHidden
                });
                if (arr.Count >= 32)
                    break;
            }
        }

        lock (Gate)
        {
            var root = TryRead();
            if (root == null)
                return;
            root["notepadWindows"] = arr;
            Write(root);
        }
    }

    public static SavedQuickNoteWindow? ReadQuickNoteWindow()
    {
        lock (Gate)
        {
            var root = TryRead();
            if (root?["quickNoteWindow"] is not JsonObject obj)
                return null;
            var width = ReadDouble(obj, "width");
            var height = ReadDouble(obj, "height");
            if (width < 260 || height < 200)
                return null;
            return new SavedQuickNoteWindow(
                Left: ReadDouble(obj, "left"),
                Top: ReadDouble(obj, "top"),
                Width: width,
                Height: height);
        }
    }

    public static void SaveQuickNoteWindow(Window window)
    {
        var source = window.WindowState == WindowState.Normal
            ? new Rect(window.Left, window.Top, window.Width, window.Height)
            : window.RestoreBounds;
        if (double.IsNaN(source.Width) || double.IsInfinity(source.Width) || source.Width < 260)
            return;
        if (double.IsNaN(source.Height) || double.IsInfinity(source.Height) || source.Height < 200)
            return;

        lock (Gate)
        {
            var root = TryRead();
            if (root == null)
                return;
            root["quickNoteWindow"] = new JsonObject
            {
                ["left"] = double.IsNaN(source.Left) || double.IsInfinity(source.Left) ? 0 : source.Left,
                ["top"] = double.IsNaN(source.Top) || double.IsInfinity(source.Top) ? 0 : source.Top,
                ["width"] = Math.Max(380, source.Width),
                ["height"] = Math.Max(280, source.Height)
            };
            Write(root);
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
                ["width"] = Math.Max(560, source.Width),
                ["height"] = Math.Max(420, source.Height),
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

        if (incoming["dictionaryConfigs"] is JsonObject dictConfigs)
            root["dictionaryConfigs"] = CleanDictionaryConfigs(dictConfigs);

        if (incoming.ContainsKey("speechVoiceId"))
            root["speechVoiceId"] = ReadString(incoming, "speechVoiceId") ?? "";

        var lastKind = ReadString(incoming, "lastMediaKind");
        if (lastKind is "audio" or "video" or "")
            root["lastMediaKind"] = lastKind;

        if (incoming.ContainsKey("audioResume"))
            root["audioResume"] = CleanResume(incoming["audioResume"], video: false);

        if (incoming.ContainsKey("videoResume"))
            root["videoResume"] = CleanResume(incoming["videoResume"], video: true);

        if (incoming["videoResumes"] is JsonObject videoResumes)
            root["videoResumes"] = CleanVideoResumes(videoResumes);

        if (incoming.ContainsKey("notepadRootDirectory"))
            root["notepadRootDirectory"] = ReadString(incoming, "notepadRootDirectory") ?? "";

        if (incoming.ContainsKey("notepadLastNotePath"))
            root["notepadLastNotePath"] = ReadString(incoming, "notepadLastNotePath") ?? "";

        if (incoming.ContainsKey("quickNoteFolder"))
            root["quickNoteFolder"] = ReadString(incoming, "quickNoteFolder") ?? "";

        if (incoming.ContainsKey("quickNoteLastNotePath"))
            root["quickNoteLastNotePath"] = ReadString(incoming, "quickNoteLastNotePath") ?? "";

        if (incoming["notepadExpandedFolders"] is JsonArray expandedFolders)
            root["notepadExpandedFolders"] = CleanStringList(expandedFolders, 500);

        if (incoming["notepadPinnedNotes"] is JsonObject pinnedNotes)
            root["notepadPinnedNotes"] = CleanPinnedNotes(pinnedNotes);

        if (incoming["notepadOpenTabs"] is JsonArray openTabs)
            root["notepadOpenTabs"] = CleanStringList(openTabs, 100);

        if (incoming.ContainsKey("lastActiveTab"))
            root["lastActiveTab"] = ReadString(incoming, "lastActiveTab") ?? "";

        var bottomBarMode = ReadString(incoming, "bottomBarMode");
        if (bottomBarMode is "controls" or "lyrics")
            root["bottomBarMode"] = bottomBarMode;

        var lang = ReadString(incoming, "language");
        if (lang != null && Localizer.Languages.Contains(lang, StringComparer.Ordinal))
            root["language"] = lang;

        var theme = ReadString(incoming, "theme");
        if (!string.IsNullOrWhiteSpace(theme))
            root["theme"] = theme.Trim();

        var sidebarSide = ReadString(incoming, "sidebarSide");
        if (sidebarSide is "left" or "right")
            root["sidebarSide"] = sidebarSide;

        if (TryBool(incoming, "sidebarHidden", out var sidebarHidden))
            root["sidebarHidden"] = sidebarHidden;

        if (TryDouble(incoming, "sidebarWidth", out var sidebarWidth) && sidebarWidth >= 160 && sidebarWidth <= 600)
            root["sidebarWidth"] = Math.Round(sidebarWidth);

        if (TryDouble(incoming, "notepadSplitRatio", out var splitRatio) && splitRatio >= 0.2 && splitRatio <= 0.8)
            root["notepadSplitRatio"] = Math.Round(splitRatio, 4);

        if (TryBool(incoming, "bottomBarHidden", out var bottomBarHidden))
            root["bottomBarHidden"] = bottomBarHidden;

        if (TryDouble(incoming, "sentenceRepeatCount", out var repeatCount))
        {
            var clamped = Math.Clamp((int)Math.Round(repeatCount), 1, 20);
            root["sentenceRepeatCount"] = clamped;
        }

        if (TryDouble(incoming, "sentenceRepeatSpan", out var repeatSpan))
        {
            var clamped = Math.Clamp((int)Math.Round(repeatSpan), 1, 10);
            root["sentenceRepeatSpan"] = clamped;
        }

        if (TryDouble(incoming, "sentenceRepeatPauseSec", out var repeatPause))
        {
            var rounded = Math.Clamp(Math.Round(repeatPause * 2.0) / 2.0, 0.0, 15.0);
            root["sentenceRepeatPauseSec"] = rounded;
        }

        if (TryDouble(incoming, "subtitleReadingClarity", out var readingClarity))
        {
            var rounded = (int)Math.Round(readingClarity);
            if (rounded is 30 or 50 or 75 or 100)
                root["subtitleReadingClarity"] = rounded;
        }

        if (TryBool(incoming, "videoSubtitleBelow", out var videoSubtitleBelow))
            root["videoSubtitleBelow"] = videoSubtitleBelow;

        if (TryDouble(incoming, "defaultImageScale", out var imageScale))
        {
            var rounded = Math.Clamp(Math.Round(imageScale * 10.0) / 10.0, 1.0, 8.0);
            root["defaultImageScale"] = rounded;
        }

        if (incoming["imageListStates"] is JsonObject imageListStates)
            root["imageListStates"] = CleanImageListStates(imageListStates);

        if (incoming["contextMenuLayouts"] is JsonObject contextMenuLayouts)
            root["contextMenuLayouts"] = CleanContextMenuLayouts(contextMenuLayouts);

        if (TryBool(incoming, "debugMode", out var debugMode))
            root["debugMode"] = debugMode;
    }

    public static string ReadTheme()
    {
        lock (Gate)
        {
            var root = TryRead();
            var theme = root != null ? ReadString(root, "theme") : null;
            return string.IsNullOrWhiteSpace(theme) ? "light" : theme.Trim();
        }
    }

    public static void SaveTheme(string themeId)
    {
        if (string.IsNullOrWhiteSpace(themeId))
            return;
        lock (Gate)
        {
            var root = TryRead() ?? new JsonObject();
            root["theme"] = themeId.Trim();
            Write(root);
        }
    }

    public static string ReadSidebarSide()
    {
        lock (Gate)
        {
            var root = TryRead();
            var side = root != null ? ReadString(root, "sidebarSide") : null;
            return side == "right" ? "right" : "left";
        }
    }

    public static void SaveSidebarSide(string side)
    {
        var normalized = side == "right" ? "right" : "left";
        lock (Gate)
        {
            var root = TryRead() ?? new JsonObject();
            root["sidebarSide"] = normalized;
            Write(root);
        }
    }

    public static bool ReadSidebarHidden()
    {
        lock (Gate)
        {
            var root = TryRead();
            return root != null && ReadBool(root, "sidebarHidden") == true;
        }
    }

    public static void SaveSidebarHidden(bool hidden)
    {
        lock (Gate)
        {
            var root = TryRead() ?? new JsonObject();
            root["sidebarHidden"] = hidden;
            Write(root);
        }
    }

    public static bool ReadSeparateNotepadTaskbar()
    {
        lock (Gate)
        {
            var root = TryRead();
            return root != null && ReadBool(root, "separateNotepadTaskbar") == true;
        }
    }

    public static void SaveSeparateNotepadTaskbar(bool separated)
    {
        lock (Gate)
        {
            var root = TryRead() ?? new JsonObject();
            root["separateNotepadTaskbar"] = separated;
            Write(root);
        }
    }

    public static string ReadLanguage()
    {
        lock (Gate)
        {
            var root = TryRead();
            var lang = root != null ? ReadString(root, "language") : null;
            return lang != null && Localizer.Languages.Contains(lang, StringComparer.Ordinal) ? lang : "zh-CN";
        }
    }

    public static void SaveLanguage(string lang)
    {
        if (!Localizer.Languages.Contains(lang, StringComparer.Ordinal))
            return;
        lock (Gate)
        {
            var root = TryRead() ?? new JsonObject();
            root["language"] = lang;
            Write(root);
        }
    }

    public static List<string> ReadEnabledDictionaries()
    {
        lock (Gate)
        {
            var root = TryRead();
            var list = new List<string>();
            if (root?["enabledDictionaries"] is not JsonArray arr)
                return list;
            foreach (var item in CleanIds(arr))
            {
                if (item != null)
                {
                    try { list.Add(item.GetValue<string>()); }
                    catch { }
                }
            }
            return list;
        }
    }

    public static void SaveEnabledDictionaries(IEnumerable<string> ids)
    {
        var arr = new JsonArray();
        if (ids != null)
        {
            foreach (var id in ids)
            {
                if (!string.IsNullOrWhiteSpace(id))
                    arr.Add(id.Trim());
            }
        }
        var cleaned = CleanIds(arr);
        lock (Gate)
        {
            var root = TryRead() ?? new JsonObject();
            root["enabledDictionaries"] = cleaned;
            Write(root);
        }
    }

    public static List<string> ReadBootstrappedDefaultDicts()
    {
        lock (Gate)
        {
            var root = TryRead();
            var list = new List<string>();
            if (root?["bootstrappedDefaultDicts"] is not JsonArray arr)
                return list;
            foreach (var item in CleanIds(arr))
            {
                if (item != null)
                {
                    try { list.Add(item.GetValue<string>()); }
                    catch { }
                }
            }
            return list;
        }
    }

    public static void SaveBootstrappedDefaultDicts(IEnumerable<string> ids)
    {
        var arr = new JsonArray();
        if (ids != null)
        {
            foreach (var id in ids)
            {
                if (!string.IsNullOrWhiteSpace(id))
                    arr.Add(id.Trim());
            }
        }
        var cleaned = CleanIds(arr);
        lock (Gate)
        {
            var root = TryRead() ?? new JsonObject();
            root["bootstrappedDefaultDicts"] = cleaned;
            Write(root);
        }
    }

    public static string? ReadSpeechVoiceId()
    {
        lock (Gate)
        {
            var root = TryRead();
            if (root == null || !root.ContainsKey("speechVoiceId"))
                return null;
            return ReadString(root, "speechVoiceId") ?? "";
        }
    }

    public static void SaveSpeechVoiceId(string id)
    {
        lock (Gate)
        {
            var root = TryRead() ?? new JsonObject();
            root["speechVoiceId"] = id ?? "";
            Write(root);
        }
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
            var rawKind = ReadString(entry, "kind");
            var kind = rawKind is "video" or "image" ? rawKind : "audio";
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
        return CleanStringList(ids, 32);
    }

    private static JsonArray CleanStringList(JsonArray items, int maxCount)
    {
        var result = new JsonArray();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var item in items)
        {
            string? val;
            try { val = item?.GetValue<string>(); }
            catch { val = null; }
            if (string.IsNullOrWhiteSpace(val))
                continue;
            var trimmed = val.Trim();
            if (!seen.Add(trimmed))
                continue;
            result.Add(trimmed);
            if (result.Count >= maxCount)
                break;
        }
        return result;
    }

    private static JsonObject CleanPinnedNotes(JsonObject map)
    {
        var result = new JsonObject();
        foreach (var kv in map)
        {
            if (result.Count >= 500)
                break;
            if (string.IsNullOrWhiteSpace(kv.Key) || kv.Value is not JsonArray arr)
                continue;
            var cleaned = CleanStringList(arr, 200);
            if (cleaned.Count > 0)
                result[kv.Key.Trim()] = cleaned;
        }
        return result;
    }

    private static JsonObject CleanContextMenuLayouts(JsonObject map)
    {
        var result = new JsonObject();
        foreach (var kv in map)
        {
            if (result.Count >= 64)
                break;
            if (string.IsNullOrWhiteSpace(kv.Key) || kv.Value is not JsonArray arr)
                continue;
            var cleaned = new JsonArray();
            var seenItems = new HashSet<string>(StringComparer.Ordinal);
            foreach (var node in arr)
            {
                string? val;
                try { val = node?.GetValue<string>(); }
                catch { val = null; }
                if (string.IsNullOrWhiteSpace(val))
                    continue;
                var trimmed = val.Trim();
                if (trimmed == "---")
                {
                    cleaned.Add("---");
                }
                else if (seenItems.Add(trimmed))
                {
                    cleaned.Add(trimmed);
                }
                if (cleaned.Count >= 64)
                    break;
            }
            if (cleaned.Count > 0)
                result[kv.Key.Trim()] = cleaned;
        }
        return result;
    }

    private static JsonObject CleanImageListStates(JsonObject map)
    {
        var result = new JsonObject();
        foreach (var kv in map)
        {
            if (result.Count >= 200)
                break;
            if (string.IsNullOrWhiteSpace(kv.Key) || kv.Value is not JsonObject entry)
                continue;
            var rootPath = ReadString(entry, "rootPath") ?? "";
            var currentDir = ReadString(entry, "currentDir") ?? "";
            var selectedImage = ReadString(entry, "selectedImage") ?? "";
            var lightbox = ReadBool(entry, "lightbox") == true;
            if (string.IsNullOrWhiteSpace(rootPath) && string.IsNullOrWhiteSpace(currentDir) && string.IsNullOrWhiteSpace(selectedImage))
                continue;
            result[kv.Key.Trim()] = new JsonObject
            {
                ["rootPath"] = rootPath,
                ["currentDir"] = currentDir,
                ["selectedImage"] = selectedImage,
                ["lightbox"] = lightbox
            };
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

    private static JsonObject CleanVideoResumes(JsonObject map)
    {
        var result = new JsonObject();
        foreach (var kv in map)
        {
            if (result.Count >= 200)
                break;
            if (string.IsNullOrWhiteSpace(kv.Key))
                continue;
            var cleaned = CleanResume(kv.Value, video: true);
            if (cleaned != null)
                result[kv.Key.Trim()] = cleaned;
        }
        return result;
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

    private static JsonObject CleanDictionaryConfigs(JsonObject raw)
    {
        var result = new JsonObject();
        foreach (var kv in raw)
        {
            if (string.IsNullOrWhiteSpace(kv.Key) || kv.Value is not JsonObject entry)
                continue;
            string id = kv.Key.Trim();
            if (id.Length > 80)
                continue;
            var cleaned = new JsonObject();
            foreach (var prop in entry)
            {
                if (prop.Value is not JsonValue val)
                    continue;
                if (val.TryGetValue<bool>(out var b))
                    cleaned[prop.Key] = b;
                else if (val.TryGetValue<int>(out var n))
                    cleaned[prop.Key] = Math.Clamp(n, 0, 64);
                else if (val.TryGetValue<double>(out var d) && !double.IsNaN(d) && !double.IsInfinity(d))
                    cleaned[prop.Key] = Math.Clamp((int)Math.Round(d), 0, 64);
            }
            if (cleaned.Count > 0)
                result[id] = cleaned;
        }
        return result;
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
