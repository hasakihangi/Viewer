namespace Viewer.Host;

internal static class AppPaths
{
    public static string RoamingRoot => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
        "Viewer");

    public static string LocalRoot => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "Viewer");

    public static string SettingsFile => Path.Combine(RoamingRoot, "settings.json");

    public static string AppIconFile => Path.Combine(RoamingRoot, "app-icon.png");

    public static string AppIconMetaFile => Path.Combine(RoamingRoot, "app-icon-meta.json");

    public static string ThemesDir => Path.Combine(RoamingRoot, "themes");

    public static string BundledThemesDir => Path.Combine(AppContext.BaseDirectory, "config", "themes");

    public static string KeybindingsFile => Path.Combine(RoamingRoot, "keybindings.json");

    public static string BundledKeybindingsFile => Path.Combine(AppContext.BaseDirectory, "config", "keybindings.json");

    public static string BundledI18nDir => Path.Combine(AppContext.BaseDirectory, "config", "i18n");

    public static string TagsFile => Path.Combine(RoamingRoot, "tags.json");

    public static string NotepadDir => Path.Combine(RoamingRoot, "notepad");

    public static string WebView2Dir => Path.Combine(LocalRoot, "WebView2");

    public static string ThumbsDir => Path.Combine(LocalRoot, "thumbs");

    public static string DictsDir => Path.Combine(LocalRoot, "dicts");

    public static string NoteScrollStateFile => Path.Combine(LocalRoot, "note-scroll-state.json");

    public static string DefaultDictsDir => Path.Combine(AppContext.BaseDirectory, "default-dicts");
}
