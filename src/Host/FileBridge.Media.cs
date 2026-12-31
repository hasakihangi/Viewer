using System.Text.Json;

namespace Viewer.Host;

public sealed partial class FileBridge
{
    public Task<string> scanPlaylist(string folderPath) => Task.Run(() => ScanMedia(folderPath, video: false));

    public Task<string> scanVideoPlaylist(string folderPath) => Task.Run(() => ScanMedia(folderPath, video: true));

    public Task<string> readVideoMeta(string path) => Task.Run(() =>
    {
        if (string.IsNullOrWhiteSpace(path) || !File.Exists(path))
            return Json(new { error = "missing" });
        var meta = TagReader.ReadMeta(path);
        return Json(new { durationMs = meta.DurationMs });
    });

    public Task<string> readSubtitles(string path) => Task.Run(() =>
    {
        if (string.IsNullOrWhiteSpace(path) || !File.Exists(path))
            return Json(new { tracks = Array.Empty<SubtitleTrack>() });
        return Json(new { tracks = SubtitleReader.Read(path) });
    });

    public Task<string> readTrackMeta(string audioPath) => Task.Run(() =>
    {
        if (string.IsNullOrWhiteSpace(audioPath) || !File.Exists(audioPath))
            return Json(new { error = "missing" });
        var meta = TagReader.ReadMeta(audioPath);
        return Json(new
        {
            title = meta.Title,
            artist = meta.Artist,
            album = meta.Album,
            durationMs = meta.DurationMs
        });
    });

    public Task<string> readSidecarLyrics(string audioPath) => Task.Run(() => TagReader.ReadSidecarLyrics(audioPath));

    public Task<string> readEmbeddedLyrics(string audioPath) => Task.Run(() => TagReader.ReadEmbeddedLyrics(audioPath));

    public Task<string> getCoverSource(string audioPath) => Task.Run(() => TagReader.GetCoverSource(audioPath));

    public Task<string> listDictionaries() => Task.Run(() => Json(DictionaryService.ListState()));

    public Task<string> importDictionaries() => Task.Run(async () => Json(await DictionaryService.PickAndImportAsync()));

    public Task<string> removeDictionary(string id) => Task.Run(async () => Json(await DictionaryService.RemoveAsync(id ?? "")));

    public Task<string> restoreDefaultDictionaries() => Task.Run(() => Json(DictionaryService.RestoreDefaults()));

    public Task<string> openDictionariesFolder() => Task.Run(() => Json(DictionaryService.OpenDictsFolder()));

    public Task<string> setEnabledDictionaries(string json) => Task.Run(() =>
    {
        try
        {
            List<string> ids;
            bool persist = true;
            using (var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(json) ? "[]" : json))
            {
                if (doc.RootElement.ValueKind == JsonValueKind.Object)
                {
                    ids = doc.RootElement.TryGetProperty("ids", out var idsEl) && idsEl.ValueKind == JsonValueKind.Array
                        ? idsEl.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.String).Select(x => x.GetString() ?? "").ToList()
                        : [];
                    if (doc.RootElement.TryGetProperty("persist", out var persistEl) && persistEl.ValueKind is JsonValueKind.True or JsonValueKind.False)
                        persist = persistEl.GetBoolean();
                }
                else
                {
                    ids = JsonSerializer.Deserialize<List<string>>(json ?? "[]") ?? [];
                }
            }
            var state = DictionaryService.SetEnabled(ids);
            if (persist)
                SettingsStore.SaveEnabledDictionaries(state.Enabled);
            return Json(new { ready = state.Ready, enabled = state.Enabled });
        }
        catch (Exception ex)
        {
            return Json(new { ready = false, enabled = Array.Empty<string>(), error = ex.Message });
        }
    });

    public Task<string> listVoices() => Task.Run(() => Json(SpeechService.ListVoices()));

    public Task<string> selectVoice(string id) => Task.Run(() => Json(SpeechService.SelectVoice(id ?? "")));

    public Task<string> speakWord(string text) => Task.Run(async () =>
    {
        await SpeechService.SpeakAsync(text ?? "");
        return "ok";
    });

    public Task<string> analyzeLines(string json) => Task.Run(() =>
    {
        var lines = new List<(int Index, string Text)>();
        try
        {
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(json) ? "{}" : json);
            if (doc.RootElement.TryGetProperty("lines", out var arr) && arr.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in arr.EnumerateArray())
                {
                    if (lines.Count >= 40)
                        break;
                    var index = item.TryGetProperty("index", out var indexEl) && indexEl.TryGetInt32(out var parsed) ? parsed : lines.Count;
                    var text = item.TryGetProperty("text", out var textEl) ? textEl.GetString() ?? "" : "";
                    lines.Add((index, text));
                }
            }
        }
        catch
        {
            return Json(new { ready = false, lines = Array.Empty<Dict.LineWords>() });
        }

        var ready = DictionaryService.IsReady;
        var analyzed = ready ? DictionaryService.Analyze(lines) : Array.Empty<Dict.LineWords>();
        return Json(new { ready, lines = analyzed });
    });

    public Task<string> lookupWord(string json) => Task.Run(() =>
    {
        string surface = "";
        string baseForm = "";
        string reading = "";
        try
        {
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(json) ? "{}" : json);
            var root = doc.RootElement;
            if (root.TryGetProperty("surface", out var surfaceEl))
                surface = surfaceEl.GetString() ?? "";
            if (root.TryGetProperty("baseForm", out var baseEl))
                baseForm = baseEl.GetString() ?? "";
            if (root.TryGetProperty("reading", out var readingEl))
                reading = readingEl.GetString() ?? "";
        }
        catch
        {
            return Json(new { surface, baseForm, reading, groups = Array.Empty<Dict.GlossGroup>() });
        }

        return Json(DictionaryService.LookupDetail(surface, baseForm, reading));
    });

    public Task<string> getMediaCacheStats() => Task.Run(() =>
    {
        var (thumbsCount, thumbsBytes) = ThumbCache.GetStats();
        var (coversCount, coversBytes) = TagReader.GetCoverCacheStats();
        return Json(new
        {
            ok = true,
            thumbsCount,
            thumbsBytes,
            coversCount,
            coversBytes,
            totalCount = thumbsCount + coversCount,
            totalBytes = thumbsBytes + coversBytes
        });
    });

    public Task<string> clearMediaCache() => Task.Run(() =>
    {
        var thumbs = ThumbCache.ClearAll();
        var covers = TagReader.ClearCoverCache();
        return Json(new
        {
            ok = true,
            deletedCount = thumbs.DeletedCount + covers.DeletedCount,
            freedBytes = thumbs.FreedBytes + covers.FreedBytes,
            remainingCount = thumbs.RemainingCount + covers.RemainingCount,
            remainingBytes = thumbs.RemainingBytes + covers.RemainingBytes
        });
    });

    private static string ScanMedia(string folderPath, bool video)
    {
        if (string.IsNullOrWhiteSpace(folderPath))
            return Json(new { ok = false, missing = true, folderPath = "", tracks = Array.Empty<TrackRow>() });

        string full;
        try
        {
            full = PathUtil.NormalizeDirectory(folderPath);
        }
        catch
        {
            return Json(new { ok = false, missing = true, folderPath, tracks = Array.Empty<TrackRow>() });
        }

        if (!Directory.Exists(full))
            return Json(new { ok = false, missing = true, folderPath = full, tracks = Array.Empty<TrackRow>() });

        try
        {
            var options = new EnumerationOptions
            {
                RecurseSubdirectories = true,
                IgnoreInaccessible = true,
                AttributesToSkip = FileAttributes.ReparsePoint,
                ReturnSpecialDirectories = false
            };

            var tracks = new List<TrackRow>();
            foreach (var file in Directory.EnumerateFiles(full, "*", options))
            {
                if (video ? !PathUtil.IsVideo(file) : !PathUtil.IsAudio(file))
                    continue;
                var relative = Path.GetRelativePath(full, file);
                var directory = Path.GetDirectoryName(relative);
                if (string.IsNullOrEmpty(directory) || directory == ".")
                    directory = "";
                tracks.Add(new TrackRow
                {
                    Path = file,
                    RelativePath = relative,
                    Title = Path.GetFileNameWithoutExtension(file),
                    Artist = "",
                    Album = "",
                    RelativeDir = directory.Replace('\\', '/'),
                    DurationMs = null
                });
            }

            tracks.Sort((a, b) => PathUtil.NaturalCompare(a.RelativePath, b.RelativePath));
            return Json(new { ok = true, missing = false, folderPath = full, tracks });
        }
        catch (UnauthorizedAccessException)
        {
            return Json(new { ok = false, missing = false, denied = true, folderPath = full, tracks = Array.Empty<TrackRow>() });
        }
        catch (Exception)
        {
            return Json(new { ok = false, missing = false, denied = true, folderPath = full, tracks = Array.Empty<TrackRow>() });
        }
    }

    private sealed class TrackRow
    {
        public string Path { get; set; } = "";
        public string RelativePath { get; set; } = "";
        public string Title { get; set; } = "";
        public string Artist { get; set; } = "";
        public string Album { get; set; } = "";
        public string RelativeDir { get; set; } = "";
        public double? DurationMs { get; set; }
    }
}
