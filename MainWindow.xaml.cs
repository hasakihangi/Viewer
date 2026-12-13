using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text.Json;
using System.Windows;
using System.Windows.Navigation;
using Microsoft.Web.WebView2.Core;
using Viwer.Host;

namespace Viwer;

public partial class MainWindow : Window
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    };

    public MainWindow()
    {
        InitializeComponent();
        SettingsStore.RestoreWindow(this);
        Loaded += async (_, _) => await StartAsync();
        Closing += (_, _) =>
        {
            DictionaryService.Changed -= OnDictionariesChanged;
            NotepadStore.NoteChanged -= OnNotepadChanged;
            NotepadWindow.CloseAll();
            SettingsStore.SaveWindow(this);
            SpeechService.Dispose();
            DictionaryService.Dispose();
        };
    }

    private async Task StartAsync()
    {
        try
        {
            string? version = null;
            try
            {
                version = CoreWebView2Environment.GetAvailableBrowserVersionString();
            }
            catch
            {
                version = null;
            }

            if (string.IsNullOrEmpty(version))
            {
                ShowRuntimeMissing("这台电脑没有可用的 Microsoft Edge WebView2 运行时。Viwer 需要它来显示界面。");
                return;
            }

            var environment = await WebViewEnv.GetOrCreateAsync();
            await Browser.EnsureCoreWebView2Async(environment);

            var core = Browser.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.IsSwipeNavigationEnabled = false;
            core.Settings.IsWebMessageEnabled = true;
            Browser.AllowExternalDrop = true;
            core.NavigationStarting += OnNavigationStarting;
            Browser.DefaultBackgroundColor = System.Drawing.Color.FromArgb(255, 244, 245, 247);

            var webRoot = Path.Combine(AppContext.BaseDirectory, "web");
            core.SetVirtualHostNameToFolderMapping(
                "app.local",
                webRoot,
                CoreWebView2HostResourceAccessKind.Deny);

            core.AddWebResourceRequestedFilter(
                "https://media.local/*",
                CoreWebView2WebResourceContext.All,
                CoreWebView2WebResourceRequestSourceKinds.All);
            core.WebResourceRequested += (_, args) => MediaServer.Handle(environment, args);
            core.WebMessageReceived += OnWebMessage;
            core.AddHostObjectToScript("bridge", new FileBridge());
            DictionaryService.Changed += OnDictionariesChanged;
            NotepadStore.NoteChanged += OnNotepadChanged;
            DictionaryService.StartBootstrap();
            TagReader.CleanupOldCovers();
            _ = Task.Run(ThumbCache.Cleanup);

            core.Navigate("https://app.local/index.html");
            Browser.Focus();
        }
        catch (Exception ex) when (ex is WebView2RuntimeNotFoundException or FileNotFoundException)
        {
            ShowRuntimeMissing("这台电脑没有可用的 Microsoft Edge WebView2 运行时。Viwer 需要它来显示界面。");
        }
        catch (Exception ex)
        {
            ShowRuntimeMissing("界面没有启动。" + Environment.NewLine + ex.Message);
        }
    }

    private long _htmlDropTick;

    private void OnNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
    {
        if (IsAppPage(e.Uri))
            return;

        var uri = e.Uri;
        e.Cancel = true;
        if (!TryDroppedDirectory(uri, out var directory))
            return;

        _ = ImportNavigationDropAsync(directory);
    }

    private async Task ImportNavigationDropAsync(string directory)
    {
        try
        {
            if (Environment.TickCount64 - _htmlDropTick < 1200)
                return;

            var raw = await Browser.ExecuteScriptAsync("window.__viwerPendingKind || ''");
            var kind = ScriptString(raw);
            if (kind != "videos" && kind != "songs" && kind != "auto")
                return;

            await Dispatcher.InvokeAsync(() => PublishDroppedFolders([directory], kind));
        }
        catch
        {
            // The page went away before the drop could be checked.
        }
    }

    private static bool IsAppPage(string? uri)
    {
        return uri != null && uri.StartsWith("https://app.local/", StringComparison.OrdinalIgnoreCase);
    }

    private static bool TryDroppedDirectory(string? uri, out string directory)
    {
        directory = "";
        if (string.IsNullOrEmpty(uri) || !uri.StartsWith("file:", StringComparison.OrdinalIgnoreCase))
            return false;

        try
        {
            var path = new Uri(uri).LocalPath;
            if (!Directory.Exists(path))
                return false;
            directory = PathUtil.NormalizeDirectory(path);
            return true;
        }
        catch
        {
            return false;
        }
    }

    private void OnWebMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        string? message = null;
        try
        {
            message = e.TryGetWebMessageAsString();
        }
        catch
        {
            message = null;
        }

        if (string.IsNullOrEmpty(message))
        {
            try
            {
                message = e.WebMessageAsJson;
            }
            catch
            {
                return;
            }
        }

        if (string.IsNullOrEmpty(message) || !TryImportKind(message, out var kind))
            return;

        if (e.AdditionalObjects == null || e.AdditionalObjects.Count == 0)
            return;

        var paths = new List<string>();
        foreach (var obj in e.AdditionalObjects)
        {
            if (!TryObjectPath(obj, out var path) || !Directory.Exists(path))
                continue;
            paths.Add(PathUtil.NormalizeDirectory(path));
        }

        if (paths.Count == 0)
            return;

        _htmlDropTick = Environment.TickCount64;
        PublishDroppedFolders(paths, kind);
    }

    private static bool TryImportKind(string message, out string kind)
    {
        kind = "";
        try
        {
            using var doc = JsonDocument.Parse(message);
            var root = doc.RootElement;
            if (root.ValueKind == JsonValueKind.String)
            {
                var inner = root.GetString();
                if (string.IsNullOrEmpty(inner))
                    return false;
                using var nested = JsonDocument.Parse(inner);
                return ReadImportKind(nested.RootElement, out kind);
            }

            return ReadImportKind(root, out kind);
        }
        catch
        {
            return false;
        }
    }

    private static bool ReadImportKind(JsonElement root, out string kind)
    {
        kind = "";
        if (!root.TryGetProperty("type", out var type) || type.GetString() != "importFolders")
            return false;
        if (root.TryGetProperty("kind", out var kindElement))
        {
            var value = kindElement.GetString();
            if (value == "videos" || value == "songs" || value == "auto")
                kind = value;
        }

        return true;
    }

    private static string ScriptString(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw) || raw == "null")
            return "";
        try
        {
            return JsonSerializer.Deserialize<string>(raw) ?? "";
        }
        catch
        {
            return "";
        }
    }

    private static bool TryObjectPath(object obj, out string path)
    {
        path = "";
        if (obj is CoreWebView2File file)
        {
            path = file.Path ?? "";
            return !string.IsNullOrWhiteSpace(path);
        }

        var prop = obj.GetType().GetProperty("Path");
        if (prop?.GetValue(obj) is string value && !string.IsNullOrWhiteSpace(value))
        {
            path = value;
            return true;
        }

        return false;
    }

    private void PublishDroppedFolders(IEnumerable<string> paths, string kind)
    {
        if (kind != "videos" && kind != "songs" && kind != "auto")
            return;

        var distinct = paths.Where(path => !string.IsNullOrWhiteSpace(path))
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
        if (distinct.Count == 0 || Browser.CoreWebView2 == null)
            return;

        var json = JsonSerializer.Serialize(new { type = "foldersDropped", kind, paths = distinct }, JsonOptions);
        Browser.CoreWebView2.PostWebMessageAsJson(json);
    }

    private void OnDictionariesChanged()
    {
        Dispatcher.InvokeAsync(() =>
        {
            if (Browser.CoreWebView2 == null)
                return;
            var json = JsonSerializer.Serialize(new { type = "dictionariesChanged" }, JsonOptions);
            Browser.CoreWebView2.PostWebMessageAsJson(json);
        });
    }

    private void OnNotepadChanged(string notePath, string sourceWindowId)
    {
        if (string.IsNullOrEmpty(sourceWindowId))
            return;

        Dispatcher.InvokeAsync(() =>
        {
            if (Browser.CoreWebView2 == null)
                return;
            var json = JsonSerializer.Serialize(new { type = "notepadExternalChange", notePath, sourceWindowId }, JsonOptions);
            Browser.CoreWebView2.PostWebMessageAsJson(json);
        });
    }

    private void ShowRuntimeMissing(string detail)
    {
        Browser.Visibility = Visibility.Collapsed;
        RuntimeDetail.Text = detail;
        RuntimePanel.Visibility = Visibility.Visible;
    }

    private void OpenRuntimeDownload(object sender, RequestNavigateEventArgs e)
    {
        Process.Start(new ProcessStartInfo(e.Uri.AbsoluteUri) { UseShellExecute = true });
        e.Handled = true;
    }
}
