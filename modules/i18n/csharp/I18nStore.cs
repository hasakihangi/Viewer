using System.Text;
using Microsoft.VisualBasic.FileIO;

namespace I18n;

/// <summary>
/// Framework-agnostic localization store that resolves strings, inline SVGs, and indexed images
/// from an i18n root directory containing strings.csv and per-language svg/ and img/ folders.
/// </summary>
public sealed class I18nStore
{
    private static readonly Dictionary<string, (string Mime, int Priority)> ImageExtensions =
        new(StringComparer.OrdinalIgnoreCase)
        {
            [".avif"] = ("image/avif", 6),
            [".webp"] = ("image/webp", 5),
            [".png"] = ("image/png", 4),
            [".jpg"] = ("image/jpeg", 3),
            [".jpeg"] = ("image/jpeg", 2),
            [".gif"] = ("image/gif", 1),
            [".bmp"] = ("image/bmp", 0),
            [".ico"] = ("image/x-icon", 0),
        };

    private readonly object _gate = new();
    private readonly string _rootDir;
    private readonly string _fallbackLang;
    private readonly string _assetBaseUrl;

    private Dictionary<string, Dictionary<string, string>>? _csvTable;
    private List<string> _languages = [];
    private Dictionary<string, string> _currentStrings = new(StringComparer.Ordinal);
    private Dictionary<string, string> _currentSvgs = new(StringComparer.Ordinal);
    private Dictionary<string, I18nImageEntry> _currentImages = new(StringComparer.Ordinal);
    private Dictionary<string, Dictionary<string, I18nImageEntry>> _imagesByLang = new(StringComparer.Ordinal);
    private long _revision;

    public I18nStore(string rootDir, string fallbackLang = "zh-CN", string assetBaseUrl = "https://i18n.local")
    {
        _rootDir = Path.GetFullPath(rootDir);
        _fallbackLang = string.IsNullOrWhiteSpace(fallbackLang) ? "zh-CN" : fallbackLang.Trim();
        _assetBaseUrl = string.IsNullOrWhiteSpace(assetBaseUrl)
            ? "https://i18n.local"
            : assetBaseUrl.TrimEnd('/');
        Current = _fallbackLang;
        _languages = [_fallbackLang];
    }

    public string RootDir => _rootDir;

    public string FallbackLang => _fallbackLang;

    public string Current { get; private set; }

    public IReadOnlyList<string> Languages
    {
        get
        {
            lock (_gate)
            {
                EnsureInitializedLocked();
                return _languages.ToArray();
            }
        }
    }

    public event Action? Changed;

    public void Load(string? lang, bool forceRescan = false)
    {
        lock (_gate)
        {
            if (forceRescan)
                _csvTable = null;

            EnsureInitializedLocked();

            var target = !string.IsNullOrWhiteSpace(lang) && _languages.Contains(lang, StringComparer.Ordinal)
                ? lang!
                : _fallbackLang;

            _revision++;

            // 1. Strings (full table -> current language with fallback)
            var nextStrings = new Dictionary<string, string>(StringComparer.Ordinal);
            if (_csvTable != null)
            {
                foreach (var (id, cols) in _csvTable)
                {
                    if (cols.TryGetValue(target, out var val) && !string.IsNullOrEmpty(val))
                        nextStrings[id] = val;
                    else if (cols.TryGetValue(_fallbackLang, out var fb) && !string.IsNullOrEmpty(fb))
                        nextStrings[id] = fb;
                    else
                        nextStrings[id] = id;
                }
            }

            // 2. SVGs (preloaded inline XML for current language with fallback)
            var nextSvgs = new Dictionary<string, string>(StringComparer.Ordinal);
            LoadSvgsForLangInto(_fallbackLang, nextSvgs);
            if (!string.Equals(target, _fallbackLang, StringComparison.Ordinal))
                LoadSvgsForLangInto(target, nextSvgs);

            // 3. Images (indexed manifest for current language with fallback)
            var fallbackImgs = ScanImagesForLang(_fallbackLang, target, _revision);
            _imagesByLang[_fallbackLang] = fallbackImgs;

            var nextImages = new Dictionary<string, I18nImageEntry>(fallbackImgs, StringComparer.Ordinal);
            if (!string.Equals(target, _fallbackLang, StringComparison.Ordinal))
            {
                var targetImgs = ScanImagesForLang(target, target, _revision);
                _imagesByLang[target] = targetImgs;
                foreach (var (id, entry) in targetImgs)
                    nextImages[id] = entry;
            }

            Current = target;
            _currentStrings = nextStrings;
            _currentSvgs = nextSvgs;
            _currentImages = nextImages;
        }

        Changed?.Invoke();
    }

    public string T(string id)
    {
        if (string.IsNullOrEmpty(id))
            return "";

        lock (_gate)
        {
            return _currentStrings.TryGetValue(id, out var value) ? value : id;
        }
    }

    public string T(string id, params (string Key, object Value)[] vars)
    {
        var text = T(id);
        foreach (var (key, value) in vars)
            text = text.Replace("{" + key + "}", Convert.ToString(value) ?? "", StringComparison.Ordinal);
        return text;
    }

    public bool HasString(string id)
    {
        if (string.IsNullOrEmpty(id))
            return false;

        lock (_gate)
        {
            return _currentStrings.ContainsKey(id);
        }
    }

    public string? GetSvg(string id)
    {
        if (string.IsNullOrEmpty(id))
            return null;

        lock (_gate)
        {
            return _currentSvgs.TryGetValue(id, out var svg) ? svg : null;
        }
    }

    public bool HasSvg(string id)
    {
        if (string.IsNullOrEmpty(id))
            return false;

        lock (_gate)
        {
            return _currentSvgs.ContainsKey(id);
        }
    }

    public string? GetImagePath(string id)
    {
        if (string.IsNullOrEmpty(id))
            return null;

        lock (_gate)
        {
            return _currentImages.TryGetValue(id, out var entry) ? entry.FilePath : null;
        }
    }

    public string? GetImageUrl(string id)
    {
        if (string.IsNullOrEmpty(id))
            return null;

        lock (_gate)
        {
            return _currentImages.TryGetValue(id, out var entry) ? entry.Url : null;
        }
    }

    public bool HasImage(string id)
    {
        if (string.IsNullOrEmpty(id))
            return false;

        lock (_gate)
        {
            return _currentImages.ContainsKey(id);
        }
    }

    public bool TryResolveImageFile(string id, string? requestedLang, out string filePath, out string contentType)
    {
        filePath = "";
        contentType = "";
        if (string.IsNullOrWhiteSpace(id))
            return false;

        var normalizedId = NormalizeId(id);
        lock (_gate)
        {
            EnsureInitializedLocked();

            if (!string.IsNullOrWhiteSpace(requestedLang) &&
                !string.Equals(requestedLang, Current, StringComparison.Ordinal) &&
                _languages.Contains(requestedLang, StringComparer.Ordinal))
            {
                if (!_imagesByLang.TryGetValue(requestedLang, out var langImgs))
                {
                    langImgs = ScanImagesForLang(requestedLang, requestedLang, _revision);
                    _imagesByLang[requestedLang] = langImgs;
                }

                if (langImgs.TryGetValue(normalizedId, out var directEntry) && File.Exists(directEntry.FilePath))
                {
                    filePath = directEntry.FilePath;
                    contentType = directEntry.ContentType;
                    return true;
                }

                if (_imagesByLang.TryGetValue(_fallbackLang, out var fbImgs) &&
                    fbImgs.TryGetValue(normalizedId, out var fbEntry) &&
                    File.Exists(fbEntry.FilePath))
                {
                    filePath = fbEntry.FilePath;
                    contentType = fbEntry.ContentType;
                    return true;
                }

                return false;
            }

            if (_currentImages.TryGetValue(normalizedId, out var entry) && File.Exists(entry.FilePath))
            {
                filePath = entry.FilePath;
                contentType = entry.ContentType;
                return true;
            }

            return false;
        }
    }

    public Dictionary<string, string> SnapshotStrings()
    {
        lock (_gate)
        {
            return new Dictionary<string, string>(_currentStrings, StringComparer.Ordinal);
        }
    }

    public I18nPackSnapshot GetPackSnapshot()
    {
        lock (_gate)
        {
            EnsureInitializedLocked();
            var imgs = new Dictionary<string, string>(_currentImages.Count, StringComparer.Ordinal);
            foreach (var (id, entry) in _currentImages)
                imgs[id] = entry.Url;

            return new I18nPackSnapshot(
                Current,
                _fallbackLang,
                _languages.ToArray(),
                new Dictionary<string, string>(_currentStrings, StringComparer.Ordinal),
                new Dictionary<string, string>(_currentSvgs, StringComparer.Ordinal),
                imgs);
        }
    }

    private void EnsureInitializedLocked()
    {
        if (_csvTable != null)
            return;

        var discoveredLangs = new List<string>();
        var result = new Dictionary<string, Dictionary<string, string>>(StringComparer.Ordinal);
        var csvPath = Path.Combine(_rootDir, "strings.csv");

        if (File.Exists(csvPath))
        {
            try
            {
                using var parser = new TextFieldParser(csvPath, Encoding.UTF8);
                parser.TextFieldType = FieldType.Delimited;
                parser.SetDelimiters(",");
                parser.HasFieldsEnclosedInQuotes = true;
                parser.TrimWhiteSpace = false;

                if (!parser.EndOfData)
                {
                    var headers = parser.ReadFields();
                    if (headers != null && headers.Length > 0)
                    {
                        var idCol = Array.FindIndex(headers,
                            h => string.Equals(h.Trim(), "id", StringComparison.OrdinalIgnoreCase));
                        if (idCol < 0)
                            idCol = 0;

                        for (var i = 0; i < headers.Length; i++)
                        {
                            if (i == idCol)
                                continue;
                            var colName = headers[i].Trim();
                            if (!string.IsNullOrEmpty(colName) && !discoveredLangs.Contains(colName, StringComparer.Ordinal))
                                discoveredLangs.Add(colName);
                        }

                        while (!parser.EndOfData)
                        {
                            var fields = parser.ReadFields();
                            if (fields == null || fields.Length <= idCol)
                                continue;

                            var id = fields[idCol].Trim();
                            if (string.IsNullOrEmpty(id))
                                continue;

                            var row = new Dictionary<string, string>(StringComparer.Ordinal);
                            for (var i = 0; i < headers.Length && i < fields.Length; i++)
                            {
                                if (i == idCol)
                                    continue;
                                var colName = headers[i].Trim();
                                if (!string.IsNullOrEmpty(colName))
                                    row[colName] = fields[i];
                            }
                            result[id] = row;
                        }
                    }
                }
            }
            catch
            {
                // Fall back to empty table so missing/corrupt CSV never crashes the host.
            }
        }

        // Also discover language subdirectories that contain svg/ or img/
        if (Directory.Exists(_rootDir))
        {
            try
            {
                foreach (var dir in Directory.EnumerateDirectories(_rootDir))
                {
                    var name = Path.GetFileName(dir);
                    if (string.IsNullOrWhiteSpace(name) || name.StartsWith('.'))
                        continue;
                    if (!Directory.Exists(Path.Combine(dir, "svg")) && !Directory.Exists(Path.Combine(dir, "img")))
                        continue;
                    if (!discoveredLangs.Contains(name, StringComparer.Ordinal))
                        discoveredLangs.Add(name);
                }
            }
            catch
            {
                // Ignore inaccessible directories.
            }
        }

        if (discoveredLangs.Count == 0)
            discoveredLangs.Add(_fallbackLang);

        _languages = discoveredLangs;
        _csvTable = result;
    }

    private void LoadSvgsForLangInto(string lang, Dictionary<string, string> target)
    {
        var svgDir = Path.Combine(_rootDir, lang, "svg");
        if (!Directory.Exists(svgDir))
            return;

        try
        {
            foreach (var file in Directory.EnumerateFiles(svgDir, "*.svg", System.IO.SearchOption.AllDirectories))
            {
                var rel = Path.GetRelativePath(svgDir, file);
                var id = StripExtension(NormalizeId(rel));
                if (string.IsNullOrEmpty(id))
                    continue;

                try
                {
                    var content = File.ReadAllText(file, Encoding.UTF8).TrimStart('\uFEFF').Trim();
                    if (!string.IsNullOrEmpty(content))
                        target[id] = content;
                }
                catch
                {
                    // Skip unreadable SVG file.
                }
            }
        }
        catch
        {
            // Ignore directory enumeration errors.
        }
    }

    private Dictionary<string, I18nImageEntry> ScanImagesForLang(string folderLang, string urlLang, long revision)
    {
        var result = new Dictionary<string, I18nImageEntry>(StringComparer.Ordinal);
        var priorities = new Dictionary<string, int>(StringComparer.Ordinal);
        var imgDir = Path.Combine(_rootDir, folderLang, "img");
        if (!Directory.Exists(imgDir))
            return result;

        try
        {
            foreach (var file in Directory.EnumerateFiles(imgDir, "*.*", System.IO.SearchOption.AllDirectories))
            {
                var ext = Path.GetExtension(file);
                if (string.IsNullOrEmpty(ext) || !ImageExtensions.TryGetValue(ext, out var info))
                    continue;

                var rel = Path.GetRelativePath(imgDir, file);
                var id = StripExtension(NormalizeId(rel));
                if (string.IsNullOrEmpty(id))
                    continue;

                if (priorities.TryGetValue(id, out var existingPriority) && existingPriority >= info.Priority)
                    continue;

                priorities[id] = info.Priority;
                var url = $"{_assetBaseUrl}/img/{EscapeIdPath(id)}?lang={Uri.EscapeDataString(urlLang)}&v={revision}";
                result[id] = new I18nImageEntry(id, folderLang, Path.GetFullPath(file), info.Mime, url);
            }
        }
        catch
        {
            // Ignore directory enumeration errors.
        }

        return result;
    }

    private static string NormalizeId(string raw)
    {
        return raw.Replace('\\', '/').Trim().Trim('/');
    }

    private static string StripExtension(string normalizedPath)
    {
        var lastSlash = normalizedPath.LastIndexOf('/');
        var lastDot = normalizedPath.LastIndexOf('.');
        return lastDot > lastSlash ? normalizedPath[..lastDot] : normalizedPath;
    }

    private static string EscapeIdPath(string id)
    {
        var parts = id.Split('/', StringSplitOptions.RemoveEmptyEntries);
        return string.Join('/', parts.Select(Uri.EscapeDataString));
    }
}
