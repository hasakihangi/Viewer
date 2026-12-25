using System.IO;
using I18n;

namespace Viewer.Host;

internal static class Localizer
{
    private static readonly I18nStore Store = new(
        AppPaths.BundledI18nDir,
        fallbackLang: "zh-CN",
        assetBaseUrl: "https://i18n.local");

    public static IReadOnlyList<string> Languages => Store.Languages;

    public static string Current => Store.Current;

    public static event Action? Changed
    {
        add => Store.Changed += value;
        remove => Store.Changed -= value;
    }

    public static void Load(string? lang) => Store.Load(lang);

    public static string T(string id) => Store.T(id);

    public static string T(string id, params (string Key, object Value)[] vars) => Store.T(id, vars);

    public static string? Svg(string id) => Store.GetSvg(id);

    public static string? ImgPath(string id) => Store.GetImagePath(id);

    public static string? ImgUrl(string id) => Store.GetImageUrl(id);

    public static bool TryResolveImageFile(string id, string? requestedLang, out string filePath, out string contentType)
        => Store.TryResolveImageFile(id, requestedLang, out filePath, out contentType);

    public static Dictionary<string, string> Snapshot() => Store.SnapshotStrings();

    public static I18nPackSnapshot GetPack() => Store.GetPackSnapshot();
}
