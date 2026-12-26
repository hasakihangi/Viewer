using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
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
    private static extern bool GetCursorPos(out NativePoint lpPoint);

    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int vKey);

    private const int WM_NCLBUTTONDOWN = 0x00A1;
    private const int HTCAPTION = 2;
    private const int VK_LBUTTON = 0x01;

    [StructLayout(LayoutKind.Sequential)]
    private struct NativePoint
    {
        public int X;
        public int Y;
    }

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

        LocationChanged += (_, _) => ScheduleSaveBounds();
        SizeChanged += (_, _) => ScheduleSaveBounds();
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

        if (_instance == null)
        {
            _instance = new QuickNoteWindow();
        }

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
        if (!_boundsRestored)
        {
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
                _boundsRestored = true;
                return;
            }

            Width = 560;
            Height = 440;
            PositionNearWorkAreaCenter();
            _boundsRestored = true;
        }
    }

    private void PositionNearWorkAreaCenter()
    {
        var work = SystemParameters.WorkArea;
        if (GetCursorPos(out var pt))
        {
            var dpi = VisualTreeHelper.GetDpi(this);
            var scaleX = dpi.DpiScaleX > 0 ? dpi.DpiScaleX : 1.0;
            var scaleY = dpi.DpiScaleY > 0 ? dpi.DpiScaleY : 1.0;
            var cx = pt.X / scaleX;
            var cy = pt.Y / scaleY;
            var left = Math.Clamp(cx - Width / 2, SystemParameters.VirtualScreenLeft + 16,
                SystemParameters.VirtualScreenLeft + SystemParameters.VirtualScreenWidth - Width - 16);
            var top = Math.Clamp(cy - Height / 3, SystemParameters.VirtualScreenTop + 16,
                SystemParameters.VirtualScreenTop + SystemParameters.VirtualScreenHeight - Height - 16);
            Left = left;
            Top = top;
            return;
        }
        Left = work.Left + Math.Max(0, (work.Width - Width) / 2);
        Top = work.Top + Math.Max(0, (work.Height - Height) / 3);
    }

    private void ShowPanel()
    {
        RestoreOrPositionBounds();
        if (WindowState == WindowState.Minimized)
            WindowState = WindowState.Normal;
        Topmost = true;
        Show();
        Activate();
        var hwnd = new WindowInteropHelper(this).Handle;
        if (hwnd != IntPtr.Zero)
            SetForegroundWindow(hwnd);

        if (_webReady)
        {
            Browser.Visibility = Visibility.Visible;
            Browser.Focus();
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
                    PostMessage(new { type = "quickNoteShown" });
                    Browser.Focus();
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
        Background = pageBg;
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
