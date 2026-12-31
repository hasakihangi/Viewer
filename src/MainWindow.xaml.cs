using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Navigation;
using System.Windows.Shell;
using Microsoft.Web.WebView2.Core;
using Viewer.Host;

namespace Viewer;

public partial class MainWindow : Window
{
    private const int SmCxpaddedborder = 92;

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int nIndex);

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    };

    private string _sidebarSide = "left";

    private bool _sidebarHidden;
    private bool _isExiting;
    private readonly TrayIcon _trayIcon;
    private readonly NoteTabBarController _tabBar;
    private readonly GlobalHotkey _quickNoteHotkey;
    private readonly TaskbarMediaController _taskbarMedia;

    public MainWindow()
    {
        InitializeComponent();
        _tabBar = new NoteTabBarController(this, Browser, TitleBarBorder, NoteTabsScroll, NoteTabsPanel, closeWhenEmpty: false);
        _trayIcon = new TrayIcon(this, RestoreFromTray, ExitApplication);
        _quickNoteHotkey = new GlobalHotkey(0x514E, QuickNoteWindow.Toggle);
        _taskbarMedia = new TaskbarMediaController(this, OnTaskbarMediaAction);
        SourceInitialized += (_, _) => _quickNoteHotkey.Attach(this);
        SettingsStore.RestoreWindow(this);
        _sidebarSide = SettingsStore.ReadSidebarSide();
        _sidebarHidden = SettingsStore.ReadSidebarHidden();
        UpdateSidebarButtonState();
        UpdateTopmostButtonState();
        ApplyThemeChrome(ThemeStore.GetCurrent());
        UpdateWindowChromeState();
        ApplyTaskbarAndIcon();
        RefreshLocalizedText();
        StateChanged += (_, _) => UpdateWindowChromeState();
        AppIcon.Changed += OnAppIconChanged;
        TaskbarGrouping.Changed += OnTaskbarGroupingChanged;
        Localizer.Changed += OnLanguageChanged;
        ThemeStore.ThemeChanged += OnThemeChanged;
        if (Application.Current != null)
            Application.Current.SessionEnding += OnSessionEnding;
        Loaded += async (_, _) => await StartAsync();
        Closing += (_, e) =>
        {
            if (!_isExiting)
            {
                e.Cancel = true;
                SettingsStore.SaveWindow(this);
                NotepadWindow.SaveAllOpenWindowsNow();
                Hide();
                return;
            }

            if (Application.Current != null)
                Application.Current.SessionEnding -= OnSessionEnding;
            _quickNoteHotkey.Dispose();
            _taskbarMedia.Dispose();
            QuickNoteWindow.Shutdown();
            _trayIcon.Dispose();
            AppIcon.Changed -= OnAppIconChanged;
            TaskbarGrouping.Changed -= OnTaskbarGroupingChanged;
            Localizer.Changed -= OnLanguageChanged;
            ThemeStore.ThemeChanged -= OnThemeChanged;
            DictionaryService.Changed -= OnDictionariesChanged;
            NotepadStore.NoteChanged -= OnNotepadChanged;
            NotepadStore.TreeChanged -= OnNotepadTreeChanged;
            NotepadWindow.BeginShutdownAndSave();
            NotepadWindow.CloseAll();
            SettingsStore.SaveWindow(this);
            SpeechService.Dispose();
            DictionaryService.Dispose();
        };
    }

    private void OnSessionEnding(object? sender, SessionEndingCancelEventArgs e)
    {
        _isExiting = true;
    }

    private void RestoreFromTray()
    {
        if (!IsVisible)
            Show();
        if (WindowState == WindowState.Minimized)
            WindowState = WindowState.Normal;
        Activate();
        if (!Topmost)
        {
            Topmost = true;
            Topmost = false;
        }
        Focus();
    }

    private void ExitApplication()
    {
        _isExiting = true;
        Close();
    }

    private void UpdateSidebarButtonState()
    {
        var isRight = _sidebarSide == "right";
        SidebarIconFill.HorizontalAlignment = isRight ? HorizontalAlignment.Right : HorizontalAlignment.Left;
        SidebarIconFill.CornerRadius = isRight ? new CornerRadius(0, 2, 2, 0) : new CornerRadius(2, 0, 0, 2);
        SidebarIconFill.Opacity = _sidebarHidden ? 0.18 : 1.0;
        var toggleTip = Localizer.T(_sidebarHidden ? "titlebar.sidebarShowHint" : "titlebar.sidebarHideHint");
        var sideTip = Localizer.T(isRight ? "titlebar.sidebarRight" : "titlebar.sidebarLeft");
        SidebarSideButton.ToolTip = toggleTip + "\n" + sideTip;
    }

    private void UpdateTopmostButtonState()
    {
        TopmostButton.Foreground = Topmost
            ? (Brush)Resources["TitleBarAccentBrush"]
            : (Brush)Resources["TitleBarFgBrush"];
        TopmostButton.ToolTip = Localizer.T(Topmost ? "notepad.pinned" : "notepad.pinTitle");
    }

    private void ApplyThemeChrome(ThemeDefinition theme)
    {
        var tb = theme.TitleBar ?? new TitleBarTheme();
        var bg = ThemeStore.ParseBrush(tb.Background, "#FFFFFF");
        var border = ThemeStore.ParseBrush(tb.Border, "#E6E8EC");
        var fg = ThemeStore.ParseBrush(tb.Foreground, "#1C1D21");
        var divider = ThemeStore.ParseBrush(tb.Divider, "#D6DAE2");
        var hover = ThemeStore.ParseBrush(tb.Hover, "rgba(0, 0, 0, 0.06)");
        var pressed = ThemeStore.ParseBrush(tb.Pressed, "rgba(0, 0, 0, 0.11)");

        var pageBg = ThemeStore.ParseBrush(theme.GetCssVar("--bg", "#F4F5F7"), "#F4F5F7");
        var mutedBrush = ThemeStore.ParseBrush(theme.GetCssVar("--muted", "#6B707A"), "#6B707A");
        var accentBrush = ThemeStore.ParseBrush(theme.GetCssVar("--accent", "#E23D3D"), "#E23D3D");

        TitleBarBorder.Background = bg;
        TitleBarBottomLine.Fill = border;
        TitleBarDivider.Background = divider;
        Resources["TitleBarFgBrush"] = fg;
        Resources["TitleBarMutedFgBrush"] = mutedBrush;
        Resources["TitleBarHoverBrush"] = hover;
        Resources["TitleBarPressedBrush"] = pressed;
        Resources["TitleBarTabActiveBgBrush"] = pageBg;
        Resources["TitleBarTabActiveBorderBrush"] = border;
        Resources["TitleBarAccentBrush"] = accentBrush;
        Background = pageBg;
        if (Browser != null)
        {
            var c = pageBg.Color;
            Browser.DefaultBackgroundColor = System.Drawing.Color.FromArgb(255, c.R, c.G, c.B);
        }
        UpdateTopmostButtonState();
        _tabBar.RenderNoteTabs();
    }

    private void OnThemeChanged(ThemeDefinition theme)
    {
        Dispatcher.InvokeAsync(() =>
        {
            ApplyThemeChrome(theme);
            if (Browser.CoreWebView2 == null)
                return;
            var json = JsonSerializer.Serialize(new { type = "themeChanged", theme }, JsonOptions);
            Browser.CoreWebView2.PostWebMessageAsJson(json);
        });
    }

    private void OnSidebarSideClick(object sender, RoutedEventArgs e)
    {
        _sidebarHidden = !_sidebarHidden;
        SettingsStore.SaveSidebarHidden(_sidebarHidden);
        UpdateSidebarButtonState();
        if (Browser.CoreWebView2 == null)
            return;
        var json = JsonSerializer.Serialize(new { type = "sidebarVisibilityChanged", hidden = _sidebarHidden }, JsonOptions);
        Browser.CoreWebView2.PostWebMessageAsJson(json);
    }

    private void OnSidebarSideRightClick(object sender, MouseButtonEventArgs e)
    {
        e.Handled = true;
        _sidebarSide = _sidebarSide == "right" ? "left" : "right";
        SettingsStore.SaveSidebarSide(_sidebarSide);
        UpdateSidebarButtonState();
        if (Browser.CoreWebView2 == null)
            return;
        var json = JsonSerializer.Serialize(new { type = "sidebarSideChanged", side = _sidebarSide }, JsonOptions);
        Browser.CoreWebView2.PostWebMessageAsJson(json);
    }

    private void OnTopmostClick(object sender, RoutedEventArgs e)
    {
        Topmost = !Topmost;
        UpdateTopmostButtonState();
    }

    private void UpdateWindowChromeState()
    {
        if (WindowState == WindowState.Maximized)
        {
            var dpi = VisualTreeHelper.GetDpi(this).DpiScaleX;
            if (dpi <= 0) dpi = 1.0;
            var padded = GetSystemMetrics(SmCxpaddedborder) / dpi;
            var border = SystemParameters.WindowResizeBorderThickness;
            RootGrid.Margin = new Thickness(
                border.Left + padded,
                border.Top + padded,
                border.Right + padded,
                border.Bottom + padded);
            Browser.Margin = new Thickness(0);
            MaximizeButton.Content = "\uE923";
            MaximizeButton.ToolTip = Localizer.T("titlebar.restore");
        }
        else
        {
            RootGrid.Margin = new Thickness(0);
            Browser.Margin = new Thickness(4, 0, 4, 4);
            MaximizeButton.Content = "\uE922";
            MaximizeButton.ToolTip = Localizer.T("titlebar.maximize");
        }
    }

    private void ApplyTaskbarAndIcon()
    {
        TaskbarGrouping.ApplyTo(this, WindowTaskbarRole.Main);
        AppIcon.ApplyTo(this, AppIconBadge.None);
    }

    private void OnTaskbarGroupingChanged()
    {
        Dispatcher.InvokeAsync(ApplyTaskbarAndIcon);
    }

    private void RefreshLocalizedText()
    {
        UpdateSidebarButtonState();
        UpdateTopmostButtonState();
        SettingsButton.ToolTip = Localizer.T("titlebar.settings");
        MinimizeButton.ToolTip = Localizer.T("titlebar.minimize");
        MaximizeButton.ToolTip = Localizer.T(WindowState == WindowState.Maximized ? "titlebar.restore" : "titlebar.maximize");
        CloseButton.ToolTip = Localizer.T("titlebar.close");
        RuntimeTitle.Text = Localizer.T("runtime.title");
        RuntimeLinkText.Text = Localizer.T("runtime.downloadLink");
        _tabBar.RenderNoteTabs();
        _taskbarMedia.RefreshLocalizedText();
    }

    private void OnTaskbarMediaAction(string action)
    {
        if (Browser.CoreWebView2 == null)
            return;
        var json = JsonSerializer.Serialize(new { type = "taskbarMediaAction", action }, JsonOptions);
        Browser.CoreWebView2.PostWebMessageAsJson(json);
    }

    private void OnAppIconChanged()
    {
        Dispatcher.InvokeAsync(() =>
        {
            ApplyTaskbarAndIcon();
            _trayIcon.UpdateIcon();
        });
    }

    private void OnLanguageChanged()
    {
        Dispatcher.InvokeAsync(() =>
        {
            RefreshLocalizedText();
            if (Browser.CoreWebView2 == null)
                return;
            var json = JsonSerializer.Serialize(new { type = "languageChanged" }, JsonOptions);
            Browser.CoreWebView2.PostWebMessageAsJson(json);
        });
    }

    private void OnSettingsClick(object sender, RoutedEventArgs e)
    {
        if (Browser.CoreWebView2 == null)
            return;
        var json = JsonSerializer.Serialize(new { type = "openSettings" }, JsonOptions);
        Browser.CoreWebView2.PostWebMessageAsJson(json);
    }

    private void OnMinimizeClick(object sender, RoutedEventArgs e)
    {
        WindowState = WindowState.Minimized;
    }

    private void OnMaximizeClick(object sender, RoutedEventArgs e)
    {
        WindowState = WindowState == WindowState.Maximized ? WindowState.Normal : WindowState.Maximized;
    }

    private void OnCloseClick(object sender, RoutedEventArgs e)
    {
        Close();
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
                ShowRuntimeMissing(Localizer.T("runtime.missing"));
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
            ApplyThemeChrome(ThemeStore.GetCurrent());

            var webRoot = Path.Combine(AppContext.BaseDirectory, "web");
            core.SetVirtualHostNameToFolderMapping(
                "app.local",
                webRoot,
                CoreWebView2HostResourceAccessKind.Deny);

            core.AddWebResourceRequestedFilter(
                "https://media.local/*",
                CoreWebView2WebResourceContext.All,
                CoreWebView2WebResourceRequestSourceKinds.All);
            core.AddWebResourceRequestedFilter(
                "https://i18n.local/*",
                CoreWebView2WebResourceContext.All,
                CoreWebView2WebResourceRequestSourceKinds.All);
            core.WebResourceRequested += (_, args) =>
            {
                if (I18nServer.CanHandle(args.Request.Uri))
                    I18nServer.Handle(environment, args);
                else
                    MediaServer.Handle(environment, args);
            };
            core.WebMessageReceived += OnWebMessage;
            core.AddHostObjectToScript("bridge", new FileBridge());
            await core.AddScriptToExecuteOnDocumentCreatedAsync(ThemeStore.BuildEarlyInitScript(ThemeStore.GetCurrent()));
            DictionaryService.Changed += OnDictionariesChanged;
            NotepadStore.NoteChanged += OnNotepadChanged;
            NotepadStore.TreeChanged += OnNotepadTreeChanged;
            DictionaryService.StartBootstrap();
            TagReader.CleanupOldCovers();
            _ = Task.Run(async () =>
            {
                await Task.Delay(TimeSpan.FromSeconds(8));
                ThumbCache.Cleanup();
            });

            core.Navigate("https://app.local/index.html");
            Browser.Focus();
            NotepadWindow.RestoreSavedWindows();
        }
        catch (Exception ex) when (ex is WebView2RuntimeNotFoundException or FileNotFoundException)
        {
            ShowRuntimeMissing(Localizer.T("runtime.missing"));
        }
        catch (Exception ex)
        {
            ShowRuntimeMissing(Localizer.T("runtime.startupFailed") + Environment.NewLine + ex.Message);
        }
    }

    private long _htmlDropTick;

    private void OnNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
    {
        if (IsAppPage(e.Uri))
            return;

        var uri = e.Uri;
        e.Cancel = true;
        if (TryDroppedDirectory(uri, out var directory))
        {
            _ = ImportNavigationDropAsync(directory);
            return;
        }
        if (TryDroppedMediaFile(uri, out var mediaFile, out var mediaKind))
        {
            _ = ImportNavigationMediaDropAsync(mediaFile, mediaKind);
        }
    }

    private async Task ImportNavigationMediaDropAsync(string filePath, string mediaKind)
    {
        try
        {
            if (Environment.TickCount64 - _htmlDropTick < 1200)
                return;

            var raw = await Browser.ExecuteScriptAsync("window.__viewerPendingKind || ''");
            var kind = ScriptString(raw);
            if (kind != "media-file")
                return;

            await Dispatcher.InvokeAsync(() => PublishDroppedMediaFile(filePath, mediaKind));
        }
        catch
        {
            // The page went away before the drop could be checked.
        }
    }

    private static bool TryDroppedMediaFile(string? uri, out string filePath, out string mediaKind)
    {
        filePath = "";
        mediaKind = "";
        if (string.IsNullOrEmpty(uri) || !uri.StartsWith("file:", StringComparison.OrdinalIgnoreCase))
            return false;

        try
        {
            var path = new Uri(uri).LocalPath;
            if (!File.Exists(path))
                return false;
            if (PathUtil.IsVideo(path))
            {
                filePath = Path.GetFullPath(path);
                mediaKind = "video";
                return true;
            }
            if (PathUtil.IsAudio(path))
            {
                filePath = Path.GetFullPath(path);
                mediaKind = "audio";
                return true;
            }
            return false;
        }
        catch
        {
            return false;
        }
    }

    private async Task ImportNavigationDropAsync(string directory)
    {
        try
        {
            if (Environment.TickCount64 - _htmlDropTick < 1200)
                return;

            var raw = await Browser.ExecuteScriptAsync("window.__viewerPendingKind || ''");
            var kind = ScriptString(raw);
            if (kind != "videos" && kind != "songs" && kind != "pictures" && kind != "auto")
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

        if (string.IsNullOrEmpty(message))
            return;

        if (_tabBar.TryHandleWebMessage(message))
            return;

        if (NativeContextMenu.TryHandleWebMessage(this, Browser, message))
            return;

        if (_taskbarMedia.TryHandleWebMessage(message))
            return;

        if (!TryImportKind(message, out var kind))
            return;

        if (e.AdditionalObjects == null || e.AdditionalObjects.Count == 0)
            return;

        if (kind == "media-file")
        {
            foreach (var obj in e.AdditionalObjects)
            {
                if (!TryObjectPath(obj, out var filePath) || !File.Exists(filePath))
                    continue;
                if (PathUtil.IsVideo(filePath))
                {
                    _htmlDropTick = Environment.TickCount64;
                    PublishDroppedMediaFile(Path.GetFullPath(filePath), "video");
                    return;
                }
                if (PathUtil.IsAudio(filePath))
                {
                    _htmlDropTick = Environment.TickCount64;
                    PublishDroppedMediaFile(Path.GetFullPath(filePath), "audio");
                    return;
                }
            }
            return;
        }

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
            if (value == "videos" || value == "songs" || value == "pictures" || value == "auto" || value == "media-file")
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
        if (kind != "videos" && kind != "songs" && kind != "pictures" && kind != "auto")
            return;

        var distinct = paths.Where(path => !string.IsNullOrWhiteSpace(path))
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
        if (distinct.Count == 0 || Browser.CoreWebView2 == null)
            return;

        var json = JsonSerializer.Serialize(new { type = "foldersDropped", kind, paths = distinct }, JsonOptions);
        Browser.CoreWebView2.PostWebMessageAsJson(json);
    }

    private void PublishDroppedMediaFile(string path, string kind)
    {
        if (string.IsNullOrWhiteSpace(path) || Browser.CoreWebView2 == null)
            return;

        var json = JsonSerializer.Serialize(new { type = "mediaFileDropped", kind, path }, JsonOptions);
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
        if (string.IsNullOrEmpty(sourceWindowId) || sourceWindowId == "main")
            return;

        Dispatcher.InvokeAsync(() =>
        {
            if (Browser.CoreWebView2 == null)
                return;
            var json = JsonSerializer.Serialize(new { type = "notepadExternalChange", notePath, sourceWindowId }, JsonOptions);
            Browser.CoreWebView2.PostWebMessageAsJson(json);
        });
    }

    private void OnNotepadTreeChanged()
    {
        Dispatcher.InvokeAsync(() =>
        {
            if (Browser.CoreWebView2 == null)
                return;
            var json = JsonSerializer.Serialize(new { type = "notepadTreeChanged" }, JsonOptions);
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
