namespace Viewer.Host;

public sealed partial class FileBridge
{
    public Task<string> loadSettings() => Task.Run(SettingsStore.LoadJson);

    public Task<string> saveSettings(string json) => Task.Run(() =>
    {
        SettingsStore.SaveFromPage(json ?? "{}");
        return "ok";
    });

    public Task<string> getAutoStart() => Task.Run(() => Json(new
    {
        enabled = AutoStart.IsEnabled()
    }));

    public Task<string> setAutoStart(bool enabled) => Task.Run(() =>
    {
        var ok = AutoStart.SetEnabled(enabled);
        return Json(new
        {
            ok,
            enabled = AutoStart.IsEnabled()
        });
    });

    public Task<string> getSeparateNotepadTaskbar() => Task.Run(() => Json(new
    {
        enabled = TaskbarGrouping.IsSeparated
    }));

    public Task<string> setSeparateNotepadTaskbar(bool enabled) => Task.Run(() =>
    {
        TaskbarGrouping.SetSeparated(enabled);
        return Json(new
        {
            ok = true,
            enabled = TaskbarGrouping.IsSeparated
        });
    });

    public Task<string> getStrings() => Task.Run(() => Json(new
    {
        lang = Localizer.Current,
        strings = Localizer.Snapshot()
    }));

    public Task<string> getI18nPack() => Task.Run(() => Json(Localizer.GetPack()));

    public Task<string> setLanguage(string lang) => Task.Run(() =>
    {
        var target = Localizer.Languages.Contains(lang, StringComparer.Ordinal) ? lang : "zh-CN";
        SettingsStore.SaveLanguage(target);
        Localizer.Load(target);
        return Json(new { ok = true, lang = Localizer.Current });
    });

    public Task<string> pickIconImage()
    {
        var dispatcher = System.Windows.Application.Current?.Dispatcher;
        if (dispatcher == null)
            return Task.FromResult("");

        return dispatcher.InvokeAsync(() =>
        {
            try
            {
                var dialog = new Microsoft.Win32.OpenFileDialog
                {
                    Title = Localizer.T("dialog.pickIcon"),
                    Filter = Localizer.T("dialog.iconFilter"),
                    Multiselect = false
                };
                var owner = System.Windows.Application.Current?.MainWindow;
                var ok = owner != null ? dialog.ShowDialog(owner) : dialog.ShowDialog();
                if (ok != true || string.IsNullOrWhiteSpace(dialog.FileName))
                    return "";
                return File.Exists(dialog.FileName) ? Path.GetFullPath(dialog.FileName) : "";
            }
            catch
            {
                return "";
            }
        }).Task;
    }

    public Task<string> getAppIconInfo() => Task.Run(AppIcon.GetInfoJson);

    public Task<string> setAppIcon(string path, double x, double y, double size, int rotation)
    {
        var dispatcher = System.Windows.Application.Current?.Dispatcher;
        if (dispatcher == null)
            return Task.FromResult(Json(new { ok = false }));

        return dispatcher.InvokeAsync(() => AppIcon.SaveCropped(path, x, y, size, rotation)).Task;
    }

    public Task<string> resetAppIcon()
    {
        var dispatcher = System.Windows.Application.Current?.Dispatcher;
        if (dispatcher == null)
            return Task.FromResult(Json(new { ok = false }));

        return dispatcher.InvokeAsync(AppIcon.Reset).Task;
    }

    public Task<string> listThemes() => Task.Run(ThemeStore.ListThemesJson);

    public Task<string> setTheme(string id) => Task.Run(() => ThemeStore.SetTheme(id));

    public Task<string> getKeybindings() => Task.Run(KeybindingsStore.LoadJson);
}
