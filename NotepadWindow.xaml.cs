using System.IO;
using System.Text.Json;
using System.Windows;
using Microsoft.Web.WebView2.Core;
using Viwer.Host;

namespace Viwer;

public partial class NotepadWindow : Window
{
    private static readonly Dictionary<string, NotepadWindow> OpenByNotePath = new(StringComparer.OrdinalIgnoreCase);
    private static readonly Dictionary<string, NotepadWindow> OpenById = new(StringComparer.Ordinal);
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    };

    private readonly string _windowId = Guid.NewGuid().ToString("N")[..12];
    private readonly string _rootDir;
    private readonly string _notePath;

    private NotepadWindow(string rootDir, string notePath)
    {
        _rootDir = Path.GetFullPath(rootDir);
        _notePath = Path.GetFullPath(notePath);
        InitializeComponent();
        Title = Path.GetFileNameWithoutExtension(_notePath) + " - Note Pad";
        AppIcon.ApplyTo(this);
        AppIcon.Changed += OnAppIconChanged;
        ThemeStore.ThemeChanged += OnThemeChanged;
        Loaded += async (_, _) => await StartAsync();
        Closed += (_, _) =>
        {
            AppIcon.Changed -= OnAppIconChanged;
            Localizer.Changed -= OnLanguageChanged;
            ThemeStore.ThemeChanged -= OnThemeChanged;
            NotepadStore.NoteChanged -= OnNoteChanged;
            OpenByNotePath.Remove(_notePath);
            OpenById.Remove(_windowId);
        };
    }

    public static void OpenOrFocus(string rootDir, string notePath)
    {
        if (string.IsNullOrWhiteSpace(rootDir) || string.IsNullOrWhiteSpace(notePath))
            return;

        var fullNote = Path.GetFullPath(notePath);
        if (!NotepadStore.NoteExists(fullNote))
            return;

        if (OpenByNotePath.TryGetValue(fullNote, out var existing))
        {
            if (existing.WindowState == WindowState.Minimized)
                existing.WindowState = WindowState.Normal;
            existing.Activate();
            return;
        }

        var win = new NotepadWindow(rootDir, fullNote);
        OpenByNotePath[fullNote] = win;
        OpenById[win._windowId] = win;
        win.Show();
        win.Activate();
    }

    public static bool SetTopmostById(string windowId, bool topmost)
    {
        if (string.IsNullOrWhiteSpace(windowId) || !OpenById.TryGetValue(windowId, out var win))
            return false;

        win.Topmost = topmost;
        return true;
    }

    public static void CloseAll()
    {
        foreach (var win in OpenById.Values.ToList())
        {
            try { win.Close(); } catch { }
        }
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
            core.AddHostObjectToScript("bridge", new FileBridge());
            Localizer.Changed += OnLanguageChanged;
            NotepadStore.NoteChanged += OnNoteChanged;

            var url = $"https://app.local/notepad-popup.html?windowId={Uri.EscapeDataString(_windowId)}&root={Uri.EscapeDataString(_rootDir)}&note={Uri.EscapeDataString(_notePath)}";
            core.Navigate(url);
            Browser.Focus();
        }
        catch
        {
            Close();
        }
    }

    private void OnAppIconChanged()
    {
        Dispatcher.InvokeAsync(() => AppIcon.ApplyTo(this));
    }

    private void OnThemeChanged(ThemeDefinition theme)
    {
        Dispatcher.InvokeAsync(() =>
        {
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
        if (!string.Equals(notePath, _notePath, StringComparison.OrdinalIgnoreCase))
            return;

        Dispatcher.InvokeAsync(() =>
        {
            if (Browser.CoreWebView2 == null)
                return;
            var json = JsonSerializer.Serialize(new { type = "notepadExternalChange", notePath, sourceWindowId }, JsonOptions);
            Browser.CoreWebView2.PostWebMessageAsJson(json);
        });
    }
}
