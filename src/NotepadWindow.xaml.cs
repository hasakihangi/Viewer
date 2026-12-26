using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;
using Viewer.Host;

namespace Viewer;

public partial class NotepadWindow : Window
{
    private const int SmCxpaddedborder = 92;

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int nIndex);

    private static readonly Dictionary<string, NotepadWindow> OpenById = new(StringComparer.Ordinal);
    private static readonly List<NotepadWindow> OpenOrder = new();
    private static bool _isShuttingDown;
    private static DispatcherTimer? _saveTimer;
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    };

    private readonly string _windowId = Guid.NewGuid().ToString("N")[..12];
    private readonly string _rootDir;
    private readonly List<string> _initialPaths;
    private readonly string _initialActivePath;
    private readonly NoteTabBarController _tabBar;
    private string _sidebarSide;
    private bool _sidebarHidden;

    private NotepadWindow(
        string rootDir,
        List<string> initialPaths,
        Point? positionDip,
        string? initialActivePath = null,
        SavedNotepadWindow? saved = null)
    {
        _rootDir = Path.GetFullPath(rootDir);
        _initialPaths = initialPaths;
        _initialActivePath = !string.IsNullOrWhiteSpace(initialActivePath)
            && initialPaths.Any(p => string.Equals(p, initialActivePath, StringComparison.OrdinalIgnoreCase))
            ? initialActivePath
            : initialPaths[0];
        _sidebarSide = saved != null
            ? (saved.SidebarSide == "right" ? "right" : "left")
            : SettingsStore.ReadSidebarSide();
        _sidebarHidden = saved?.SidebarHidden == true;

        InitializeComponent();
        _tabBar = new NoteTabBarController(this, Browser, TitleBarBorder, NoteTabsScroll, NoteTabsPanel, closeWhenEmpty: true);

        if (saved != null)
        {
            SettingsStore.ApplyWindowBounds(
                this,
                saved.Left,
                saved.Top,
                saved.Width,
                saved.Height,
                saved.Maximized,
                fallbackWidth: 860,
                fallbackHeight: 620);
            Topmost = saved.Topmost;
        }
        else if (positionDip.HasValue)
        {
            WindowStartupLocation = WindowStartupLocation.Manual;
            Left = Math.Max(SystemParameters.VirtualScreenLeft, positionDip.Value.X - 120);
            Top = Math.Max(SystemParameters.VirtualScreenTop, positionDip.Value.Y - 16);
        }

        UpdateWindowTitle();
        UpdateSidebarButtonState();
        UpdateTopmostButtonState();
        ApplyThemeChrome(ThemeStore.GetCurrent());
        UpdateWindowChromeState();
        AppIcon.ApplyTo(this);
        RefreshLocalizedText();

        StateChanged += (_, _) =>
        {
            UpdateWindowChromeState();
            ScheduleSaveAllOpenWindows();
        };
        LocationChanged += (_, _) => ScheduleSaveAllOpenWindows();
        SizeChanged += (_, _) => ScheduleSaveAllOpenWindows();
        _tabBar.TabsChanged += OnTabsChanged;
        AppIcon.Changed += OnAppIconChanged;
        Localizer.Changed += OnLanguageChanged;
        ThemeStore.ThemeChanged += OnThemeChanged;
        Loaded += async (_, _) => await StartAsync();
        Closed += (_, _) =>
        {
            AppIcon.Changed -= OnAppIconChanged;
            Localizer.Changed -= OnLanguageChanged;
            ThemeStore.ThemeChanged -= OnThemeChanged;
            NotepadStore.NoteChanged -= OnNoteChanged;
            NotepadStore.TreeChanged -= OnTreeChanged;
            _tabBar.TabsChanged -= OnTabsChanged;
            OpenById.Remove(_windowId);
            OpenOrder.Remove(this);
            if (!_isShuttingDown)
                SaveAllOpenWindowsNow();
        };
    }

    private static string GetDisplayTitle(string path)
    {
        var name = Path.GetFileName(path.TrimEnd('\\', '/'));
        if (name.EndsWith(".photo-album", StringComparison.OrdinalIgnoreCase))
            return name[..^".photo-album".Length];
        return Path.GetFileNameWithoutExtension(name);
    }

    private void OnTabsChanged()
    {
        UpdateWindowTitle();
        ScheduleSaveAllOpenWindows();
    }

    private void UpdateWindowTitle()
    {
        var activeTitle = _tabBar.ActiveTabTitle;
        if (string.IsNullOrWhiteSpace(activeTitle))
        {
            var path = !string.IsNullOrWhiteSpace(_tabBar.ActiveTabPath) ? _tabBar.ActiveTabPath : _initialActivePath;
            activeTitle = GetDisplayTitle(path);
        }
        Title = string.IsNullOrWhiteSpace(activeTitle) ? "Note Pad" : $"{activeTitle} - Note Pad";
    }

    public static void OpenOrFocus(string rootDir, string notePath)
    {
        OpenNew(rootDir, notePath, null);
    }

    public static void OpenNew(string rootDir, string targetPath, Point? positionDip = null)
    {
        if (string.IsNullOrWhiteSpace(targetPath))
            return;
        OpenNew(rootDir, new[] { targetPath }, positionDip);
    }

    public static void OpenNew(string rootDir, IReadOnlyList<string> targetPaths, Point? positionDip = null)
    {
        if (string.IsNullOrWhiteSpace(rootDir) || targetPaths == null || targetPaths.Count == 0)
            return;

        var valid = FilterValidPaths(targetPaths);
        if (valid.Count == 0)
            return;

        var win = new NotepadWindow(rootDir, valid, positionDip);
        OpenById[win._windowId] = win;
        OpenOrder.Add(win);
        win.Show();
        win.Activate();
        ScheduleSaveAllOpenWindows();
    }

    private static List<string> FilterValidPaths(IReadOnlyList<string> targetPaths)
    {
        var valid = new List<string>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var raw in targetPaths)
        {
            if (string.IsNullOrWhiteSpace(raw))
                continue;
            string fullTarget;
            try { fullTarget = Path.GetFullPath(raw); }
            catch { continue; }
            if (!seen.Add(fullTarget))
                continue;
            var isAlbum = fullTarget.EndsWith(".photo-album", StringComparison.OrdinalIgnoreCase) && Directory.Exists(fullTarget);
            if (!isAlbum && !NotepadStore.NoteExists(fullTarget))
                continue;
            valid.Add(fullTarget);
        }
        return valid;
    }

    public static void RestoreSavedWindows()
    {
        var savedList = SettingsStore.ReadNotepadWindows();
        if (savedList.Count == 0)
            return;

        foreach (var saved in savedList)
        {
            if (string.IsNullOrWhiteSpace(saved.RootDir) || !Directory.Exists(saved.RootDir))
                continue;
            var valid = FilterValidPaths(saved.Tabs);
            if (valid.Count == 0)
                continue;

            var active = !string.IsNullOrWhiteSpace(saved.ActivePath)
                ? valid.FirstOrDefault(p => string.Equals(p, saved.ActivePath, StringComparison.OrdinalIgnoreCase)) ?? valid[0]
                : valid[0];

            var win = new NotepadWindow(saved.RootDir, valid, positionDip: null, initialActivePath: active, saved: saved);
            OpenById[win._windowId] = win;
            OpenOrder.Add(win);
            win.Show();
        }
    }

    private SavedNotepadWindow CaptureState()
    {
        var source = WindowState == WindowState.Normal
            ? new Rect(Left, Top, Width, Height)
            : RestoreBounds;
        var currentTabs = _tabBar.TabPaths;
        var tabs = currentTabs.Count > 0 ? currentTabs.ToList() : _initialPaths.ToList();
        var active = !string.IsNullOrWhiteSpace(_tabBar.ActiveTabPath) ? _tabBar.ActiveTabPath : _initialActivePath;
        var rootDir = !string.IsNullOrWhiteSpace(_tabBar.RootDir) ? _tabBar.RootDir : _rootDir;
        return new SavedNotepadWindow(
            RootDir: rootDir,
            Tabs: tabs,
            ActivePath: active,
            Left: source.Left,
            Top: source.Top,
            Width: Math.Max(MinWidth, source.Width),
            Height: Math.Max(MinHeight, source.Height),
            Maximized: WindowState == WindowState.Maximized,
            Topmost: Topmost,
            SidebarSide: _sidebarSide,
            SidebarHidden: _sidebarHidden);
    }

    public static void SaveAllOpenWindowsNow()
    {
        _saveTimer?.Stop();
        var snapshots = OpenOrder
            .Where(w => w.IsLoaded || OpenById.ContainsKey(w._windowId))
            .Select(w => w.CaptureState())
            .ToList();
        SettingsStore.SaveNotepadWindows(snapshots);
    }

    public static void BeginShutdownAndSave()
    {
        _isShuttingDown = true;
        SaveAllOpenWindowsNow();
    }

    private static void ScheduleSaveAllOpenWindows()
    {
        if (_isShuttingDown)
            return;
        if (_saveTimer == null)
        {
            _saveTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(300) };
            _saveTimer.Tick += (_, _) =>
            {
                _saveTimer.Stop();
                if (!_isShuttingDown)
                    SaveAllOpenWindowsNow();
            };
        }
        _saveTimer.Stop();
        _saveTimer.Start();
    }

    public static bool SetTopmostById(string windowId, bool topmost)
    {
        if (string.IsNullOrWhiteSpace(windowId) || !OpenById.TryGetValue(windowId, out var win))
            return false;

        win.Topmost = topmost;
        win.UpdateTopmostButtonState();
        ScheduleSaveAllOpenWindows();
        return true;
    }

    public static void CloseAll()
    {
        foreach (var win in OpenById.Values.ToList())
        {
            try { win.Close(); } catch { }
        }
    }

    private void UpdateSidebarButtonState()
    {
        SidebarIconFlip.ScaleX = _sidebarSide == "right" ? 1 : -1;
        SidebarIconFill.Opacity = _sidebarHidden ? 0.18 : 1.0;
        var sideTip = Localizer.T(_sidebarSide == "right" ? "titlebar.sidebarRight" : "titlebar.sidebarLeft");
        var toggleTip = Localizer.T(_sidebarHidden ? "titlebar.sidebarShowHint" : "titlebar.sidebarHideHint");
        SidebarSideButton.ToolTip = sideTip + "\n" + toggleTip;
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
        var bg = ParseBrush(tb.Background, "#FFFFFF");
        var border = ParseBrush(tb.Border, "#E6E8EC");
        var fg = ParseBrush(tb.Foreground, "#1C1D21");
        var divider = ParseBrush(tb.Divider, "#D6DAE2");
        var hover = ParseBrush(tb.Hover, "#0F000000");
        var pressed = ParseBrush(tb.Pressed, "#1C000000");

        var pageBgHex = theme.Colors.TryGetValue("--bg", out var v) && !string.IsNullOrWhiteSpace(v) ? v : "#F4F5F7";
        var pageBg = ParseBrush(pageBgHex, "#F4F5F7");
        var mutedHex = theme.Colors.TryGetValue("--muted", out var mv) && !string.IsNullOrWhiteSpace(mv) ? mv : "#6B707A";
        var mutedBrush = ParseBrush(mutedHex, "#6B707A");
        var accentHex = theme.Colors.TryGetValue("--accent", out var av) && !string.IsNullOrWhiteSpace(av) ? av : "#E23D3D";
        var accentBrush = ParseBrush(accentHex, "#E23D3D");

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

    private static SolidColorBrush ParseBrush(string? hex, string fallback)
    {
        try
        {
            if (!string.IsNullOrWhiteSpace(hex))
            {
                var color = (Color)ColorConverter.ConvertFromString(hex);
                var brush = new SolidColorBrush(color);
                brush.Freeze();
                return brush;
            }
        }
        catch { }
        var fb = (Color)ColorConverter.ConvertFromString(fallback);
        var fbBrush = new SolidColorBrush(fb);
        fbBrush.Freeze();
        return fbBrush;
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

    private void RefreshLocalizedText()
    {
        UpdateSidebarButtonState();
        UpdateTopmostButtonState();
        MinimizeButton.ToolTip = Localizer.T("titlebar.minimize");
        MaximizeButton.ToolTip = Localizer.T(WindowState == WindowState.Maximized ? "titlebar.restore" : "titlebar.maximize");
        CloseButton.ToolTip = Localizer.T("titlebar.close");
        _tabBar.RenderNoteTabs();
    }

    private void OnSidebarSideClick(object sender, RoutedEventArgs e)
    {
        _sidebarSide = _sidebarSide == "right" ? "left" : "right";
        UpdateSidebarButtonState();
        ScheduleSaveAllOpenWindows();
        if (Browser.CoreWebView2 == null)
            return;
        var json = JsonSerializer.Serialize(new { type = "sidebarSideChanged", side = _sidebarSide }, JsonOptions);
        Browser.CoreWebView2.PostWebMessageAsJson(json);
    }

    private void OnSidebarSideRightClick(object sender, MouseButtonEventArgs e)
    {
        e.Handled = true;
        _sidebarHidden = !_sidebarHidden;
        UpdateSidebarButtonState();
        ScheduleSaveAllOpenWindows();
        if (Browser.CoreWebView2 == null)
            return;
        var json = JsonSerializer.Serialize(new { type = "sidebarVisibilityChanged", hidden = _sidebarHidden }, JsonOptions);
        Browser.CoreWebView2.PostWebMessageAsJson(json);
    }

    private void OnTopmostClick(object sender, RoutedEventArgs e)
    {
        Topmost = !Topmost;
        UpdateTopmostButtonState();
        ScheduleSaveAllOpenWindows();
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
            core.NavigationCompleted += (_, _) =>
            {
                Browser.Visibility = Visibility.Visible;
                Browser.Focus();
            };
            NotepadStore.NoteChanged += OnNoteChanged;
            NotepadStore.TreeChanged += OnTreeChanged;

            var tabParams = string.Concat(_initialPaths.Select(p => $"&tab={Uri.EscapeDataString(p)}"));
            var sidebarHiddenParam = _sidebarHidden ? "&sidebarHidden=1" : "";
            var url = $"https://app.local/index.html?mode=notepad&windowId={Uri.EscapeDataString(_windowId)}&root={Uri.EscapeDataString(_rootDir)}&note={Uri.EscapeDataString(_initialActivePath)}{tabParams}&sidebarSide={Uri.EscapeDataString(_sidebarSide)}{sidebarHiddenParam}";
            core.Navigate(url);
        }
        catch
        {
            Close();
        }
    }

    private void OnWebMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        string? message = null;
        try { message = e.TryGetWebMessageAsString(); }
        catch { message = null; }

        if (string.IsNullOrEmpty(message))
        {
            try { message = e.WebMessageAsJson; }
            catch { return; }
        }

        if (string.IsNullOrEmpty(message))
            return;

        _tabBar.TryHandleWebMessage(message);
    }

    private void OnAppIconChanged()
    {
        Dispatcher.InvokeAsync(() => AppIcon.ApplyTo(this));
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

    private void OnNoteChanged(string notePath, string sourceWindowId)
    {
        if (string.Equals(sourceWindowId, _windowId, StringComparison.Ordinal))
            return;

        Dispatcher.InvokeAsync(() =>
        {
            if (Browser.CoreWebView2 == null)
                return;
            var json = JsonSerializer.Serialize(new { type = "notepadExternalChange", notePath, sourceWindowId }, JsonOptions);
            Browser.CoreWebView2.PostWebMessageAsJson(json);
        });
    }

    private void OnTreeChanged()
    {
        Dispatcher.InvokeAsync(() =>
        {
            if (Browser.CoreWebView2 == null)
                return;
            var json = JsonSerializer.Serialize(new { type = "notepadTreeChanged" }, JsonOptions);
            Browser.CoreWebView2.PostWebMessageAsJson(json);
        });
    }
}
