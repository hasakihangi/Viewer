namespace I18n;

public sealed record I18nImageEntry(
    string Id,
    string Language,
    string FilePath,
    string ContentType,
    string Url);

public sealed record I18nPackSnapshot(
    string Lang,
    string FallbackLang,
    IReadOnlyList<string> Languages,
    IReadOnlyDictionary<string, string> Strings,
    IReadOnlyDictionary<string, string> Svgs,
    IReadOnlyDictionary<string, string> Imgs);
