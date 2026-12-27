using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;
using Viewer.Host;

namespace Viewer;

public partial class QuickNoteWindow : Window
{
    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern IntPtr GetFocus();

    [DllImport("user32.dll")]
    private static extern bool IsChild(IntPtr hWndParent, IntPtr hWnd);

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int vKey);

    private const int WM_NCLBUTTONDOWN = 0x00A1;
    private const int HTCAPTION = 2;
    private const int VK_LBUTTON = 0x01;
    private const int DwmwaUseImmersiveDarkMode = 20;

    private const string QuickWindowId = "quick-note";
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    };

    private static QuickNoteWindow? _instance;
    private static bool _isShuttingDown;

    private bool _webReady;
    private bool _pendingShowNotify;
    private bool _boundsRestored;
    private bool _focusPending;
    private readonly DispatcherTimer _saveBoundsTimer;

    private QuickNoteWindow()
    {
        InitializeComponent();
        ApplyThemeChrome(ThemeStore.GetCurrent());
        AppIcon.ApplyTo(this);

        _saveBoundsTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(350) };
        _saveBoundsTimer.Tick += (_, _) =>
        {
            _saveBoundsTimer.Stop();
            if (!_isShuttingDown && _boundsRestored)
                SettingsStore.SaveQuickNoteWindow(this);
        };

        SourceInitialized += (_, _) => ApplyDwmDarkMode(new WindowInteropHelper(this).Handle, ThemeStore.GetCurrent());
        LocationChanged += (_, _) => ScheduleSaveBounds();
        SizeChanged += (_, _) => ScheduleSaveBounds();
        Activated += (_, _) => RequestBrowserFocus();
        Closing += (_, e) =>
        {
            if (!_isShuttingDown)
            {
                e.Cancel = true;
                HidePanel();
                return;
            }
            _saveBoundsTimer.Stop();
            ThemeStore.ThemeChanged -= OnThemeChanged;
            Localizer.Changed -= OnLanguageChanged;
            NotepadStore.NoteChanged -= OnNoteChanged;
            NotepadStore.TreeChanged -= OnTreeChanged;
        };

        ThemeStore.ThemeChanged += OnThemeChanged;
        Localizer.Changed += OnLanguageChanged;
        NotepadStore.NoteChanged += OnNoteChanged;
        NotepadStore.TreeChanged += OnTreeChanged;
        Loaded += async (_, _) => await EnsureWebViewAsync();
    }

    public static void Toggle()
    {
        if (_isShuttingDown)
            return;

        if (_instance != null && _instance.IsVisible)
        {
            _instance.HidePanel();
            return;
        }

        _instance ??= new QuickNoteWindow();
        _instance.ShowPanel();
    }

    public static void Shutdown()
    {
        _isShuttingDown = true;
        if (_instance == null)
            return;
        try
        {
            if (_instance._boundsRestored)
                SettingsStore.SaveQuickNoteWindow(_instance);
            _instance.Close();
        }
        catch { }
        _instance = null;
    }

    private void RestoreOrPositionBounds()
    {
        if (_boundsRestored)
            return;

        var saved = SettingsStore.ReadQuickNoteWindow();
        if (saved != null)
        {
            SettingsStore.ApplyWindowBounds(
                this,
                saved.Left,
                saved.Top,
                saved.Width,
                saved.Height,
                maximized: false,
                fallbackWidth: 560,
                fallbackHeight: 440);
            if (WindowStartupLocation == WindowStartupLocation.Manual)
            {
                _boundsRestored = true;
                return;
            }
        }

        var work = SystemParameters.WorkArea;
        WindowStartupLocation = WindowStartupLocation.Manual;
        Width = 560;
        Height = 440;
        Left = work.Left + Math.Max(0, (work.Width - Width) / 2);
        Top = work.Top + Math.Max(0, (work.Height - Height) * 2 / 3);
        _boundsRestored = true;
    }

    private bool IsFocusInsideBrowser()
    {
        var hostHwnd = Browser.Handle;
        if (hostHwnd == IntPtr.Zero)
            return false;
        var focused = GetFocus();
        return focused == hostHwnd || (focused != IntPtr.Zero && IsChild(hostHwnd, focused));
    }

    private void RequestBrowserFocus()
    {
        if (_focusPending)
            return;
        _focusPending = true;
        Dispatcher.InvokeAsync(() =>
        {
            _focusPending = false;
            if (_isShuttingDown || !IsVisible || !_webReady || !IsActive)
                return;
            if (!IsFocusInsideBrowser())
                Browser.Focus();
        }, DispatcherPriority.Input);
    }

    private static void ApplyDwmDarkMode(IntPtr hwnd, ThemeDefinition theme)
    {
        if (hwnd == IntPtr.Zero)
            return;
        try
        {
            var dark = string.Equals(theme.ColorScheme, "dark", StringComparison.OrdinalIgnoreCase) ? 1 : 0;
            DwmSetWindowAttribute(hwnd, DwmwaUseImmersiveDarkMode, ref dark, sizeof(int));
        }
        catch { }
    }

    private void ShowPanel()
    {
        RestoreOrPositionBounds();
        if (WindowState == WindowState.Minimized)
            WindowState = WindowState.Normal;

        Topmost = true;
        if (!IsVisible)
            Show();
        Activate();
        var hwnd = new WindowInteropHelper(this).Handle;
        if (hwnd != IntPtr.Zero)
            SetForegroundWindow(hwnd);

        if (_webReady)
        {
            Browser.Visibility = Visibility.Visible;
            RequestBrowserFocus();
            PostMessage(new { type = "quickNoteShown" });
        }
        else
        {
            _pendingShowNotify = true;
        }
    }

    private void HidePanel()
    {
        if (!IsVisible)
            return;
        if (_boundsRestored)
            SettingsStore.SaveQuickNoteWindow(this);
        PostMessage(new { type = "quickNoteWillHide" });
        FocusManager.SetFocusedElement(this, null);
        Hide();
    }

    private void ScheduleSaveBounds()
    {
        if (_isShuttingDown || !_boundsRestored || !IsVisible)
            return;
        _saveBoundsTimer.Stop();
        _saveBoundsTimer.Start();
    }

    private async Task EnsureWebViewAsync()
    {
        if (_webReady)
            return;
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
                _webReady = true;
                Browser.Visibility = Visibility.Visible;
                if (_pendingShowNotify && IsVisible)
                {
                    _pendingShowNotify = false;
                    RequestBrowserFocus();
                    PostMessage(new { type = "quickNoteShown" });
                }
            };

            core.Navigate($"https://app.local/quick-note.html?windowId={Uri.EscapeDataString(QuickWindowId)}");
        }
        catch
        {
            Hide();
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

        try
        {
            using var doc = JsonDocument.Parse(message);
            var root = doc.RootElement;
            if (root.ValueKind == JsonValueKind.String)
            {
                var inner = root.GetString();
                if (string.IsNullOrEmpty(inner))
                    return;
                using var nested = JsonDocument.Parse(inner);
                HandleWebMessageRoot(nested.RootElement);
                return;
            }
            HandleWebMessageRoot(root);
        }
        catch { }
    }

    private void HandleWebMessageRoot(JsonElement root)
    {
        if (!root.TryGetProperty("type", out var typeProp))
            return;
        var type = typeProp.GetString();
        if (type == "quickNoteHide")
        {
            Dispatcher.InvokeAsync(HidePanel);
        }
        else if (type == "quickNoteStartDrag")
        {
            Dispatcher.InvokeAsync(() =>
            {
                if ((GetAsyncKeyState(VK_LBUTTON) & 0x8000) == 0)
                    return;
                var hwnd = new WindowInteropHelper(this).Handle;
                if (hwnd == IntPtr.Zero)
                    return;
                ReleaseCapture();
                SendMessage(hwnd, WM_NCLBUTTONDOWN, (IntPtr)HTCAPTION, IntPtr.Zero);
            });
        }
    }

    private void PostMessage(object payload)
    {
        if (Browser.CoreWebView2 == null)
            return;
        try
        {
            var json = JsonSerializer.Serialize(payload, JsonOptions);
            Browser.CoreWebView2.PostWebMessageAsJson(json);
        }
        catch { }
    }

    private void ApplyThemeChrome(ThemeDefinition theme)
    {
        var tb = theme.TitleBar ?? new TitleBarTheme();
        var border = ParseBrush(tb.Border, "#D6DAE2");
        var pageBgHex = theme.Colors.TryGetValue("--bg", out var v) && !string.IsNullOrWhiteSpace(v) ? v : "#F4F5F7";
        var pageBg = ParseBrush(pageBgHex, "#F4F5F7");

        OuterBorder.BorderBrush = border;
        OuterBorder.Background = pageBg;
        Background = pageBg;
        ApplyDwmDarkMode(new WindowInteropHelper(this).Handle, theme);
        if (Browser != null)
        {
            var c = pageBg.Color;
            Browser.DefaultBackgroundColor = System.Drawing.Color.FromArgb(255, c.R, c.G, c.B);
        }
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

    private void OnThemeChanged(ThemeDefinition theme)
    {
        Dispatcher.InvokeAsync(() =>
        {
            ApplyThemeChrome(theme);
            PostMessage(new { type = "themeChanged", theme });
        });
    }

    private void OnLanguageChanged()
    {
        Dispatcher.InvokeAsync(() => PostMessage(new { type = "languageChanged" }));
    }

    private void OnNoteChanged(string notePath, string sourceWindowId)
    {
        if (string.Equals(sourceWindowId, QuickWindowId, StringComparison.Ordinal))
            return;
        Dispatcher.InvokeAsync(() =>
        {
            PostMessage(new { type = "notepadExternalChange", notePath, sourceWindowId });
        });
    }

    private void OnTreeChanged()
    {
        Dispatcher.InvokeAsync(() => PostMessage(new { type = "notepadTreeChanged" }));
    }
}
