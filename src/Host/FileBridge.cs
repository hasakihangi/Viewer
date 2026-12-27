using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Viewer.Host;

[System.Runtime.InteropServices.ComVisible(true)]
public sealed class FileBridge
{
    private static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.Never
    };

    public Task<string> listDirectory(string path) => Task.Run(() => ListDirectory(path));

    public Task<string> neighborImage(string directoryPath, int direction) => Task.Run(() => NeighborImage(directoryPath, direction));

    public Task<string> neighborImageScoped(string directoryPath, int direction, string rootPath) => Task.Run(() => NeighborImageScoped(directoryPath, direction, rootPath));

    public Task<string> deleteImage(string path) => Task.Run(() => DeleteImage(path));

    public Task<string> createFolder(string directory, string name) => Task.Run(() => ImageClipboard.CreateFolder(directory, name));

    public Task<string> renameFolder(string path, string newName) => Task.Run(() => ImageClipboard.RenameFolder(path, newName));

    public Task<bool> fileExists(string path) => Task.Run(() =>
    {
        try { return !string.IsNullOrWhiteSpace(path) && File.Exists(path); }
        catch { return false; }
    });

    public Task<string> loadTags() => Task.Run(ImageTagStore.LoadJson);

    public Task<string> createTag(string name) => Task.Run(() => ImageTagStore.CreateTag(name));

    public Task<string> renameTag(string id, string newName) => Task.Run(() => ImageTagStore.RenameTag(id, newName));

    public Task<string> deleteTag(string id) => Task.Run(() => ImageTagStore.DeleteTag(id));

    public Task<string> setImageTag(string json) => Task.Run(() => ImageTagStore.SetImageTag(json));

    public Task<string> filterImagesByTags(string json) => Task.Run(() => ImageTagStore.FilterImages(json));

    public Task<string> stageImages(string json) => ImageClipboard.Stage(json);

    public Task<string> clipboardKind() => ImageClipboard.Kind();

    public Task<string> pasteImages(string directory) => ImageClipboard.Paste(directory);

    public Task<string> moveInto(string json) => ImageClipboard.MoveInto(json);

    public Task<string> copyInto(string json) => ImageClipboard.CopyInto(json);

    public Task<string> getParent(string path) => Task.Run(() =>
    {
        try
        {
            if (string.IsNullOrWhiteSpace(path))
                return "";
            return PathUtil.Parent(path) ?? "";
        }
        catch
        {
            return "";
        }
    });

    public Task<string> getPicturesFolder() => Task.Run(PathUtil.PicturesFolder);

    public Task<string> revealInExplorer(string path) => Task.Run(() => RevealInExplorer(path));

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

    public Task<string> pickFolders()
    {
        var dispatcher = System.Windows.Application.Current?.Dispatcher;
        if (dispatcher == null)
            return Task.FromResult("[]");

        return dispatcher.InvokeAsync(() =>
        {
            try
            {
                var dialog = new Microsoft.Win32.OpenFolderDialog
                {
                    Title = Localizer.T("dialog.pickFolder"),
                    Multiselect = true
                };
                var owner = System.Windows.Application.Current?.MainWindow;
                var ok = owner != null ? dialog.ShowDialog(owner) : dialog.ShowDialog();
                if (ok != true)
                    return "[]";

                var paths = new List<string>();
                foreach (var name in dialog.FolderNames ?? [])
                {
                    try
                    {
                        if (Directory.Exists(name))
                            paths.Add(PathUtil.NormalizeDirectory(name));
                    }
                    catch
                    {
                        // Skip a path the dialog could not resolve.
                    }
                }
                return Json(paths);
            }
            catch
            {
                return "[]";
            }
        }).Task;
    }

    public Task<string> pickSingleFolder(string title)
    {
        var dispatcher = System.Windows.Application.Current?.Dispatcher;
        if (dispatcher == null)
            return Task.FromResult("");

        return dispatcher.InvokeAsync(() =>
        {
            try
            {
                var dialog = new Microsoft.Win32.OpenFolderDialog
                {
                    Title = string.IsNullOrWhiteSpace(title) ? Localizer.T("dialog.pickFolder") : title,
                    Multiselect = false
                };
                var owner = System.Windows.Application.Current?.MainWindow;
                var ok = owner != null ? dialog.ShowDialog(owner) : dialog.ShowDialog();
                if (ok != true || string.IsNullOrWhiteSpace(dialog.FolderName))
                    return "";
                return Directory.Exists(dialog.FolderName) ? PathUtil.NormalizeDirectory(dialog.FolderName) : "";
            }
            catch
            {
                return "";
            }
        }).Task;
    }

    public Task<string> detectFolderKind(string folderPath) => Task.Run(() => DetectFolderKind(folderPath));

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

    public Task<string> loadSettings() => Task.Run(SettingsStore.LoadJson);

    public Task<string> saveSettings(string json) => Task.Run(() =>
    {
        SettingsStore.SaveFromPage(json ?? "{}");
        return "ok";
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

    public Task<string> notepadListTree(string rootDir, string folderPath) => Task.Run(() => NotepadStore.ListTreeNode(rootDir, folderPath));

    public Task<string> notepadListAllNotes(string rootDir) => Task.Run(() => NotepadStore.ListAllNotes(rootDir));

    public Task<string> notepadListAllFolders(string rootDir) => Task.Run(() => NotepadStore.ListAllFolders(rootDir));

    public Task<string> notepadLoadNote(string rootDir, string notePath) => Task.Run(() => NotepadStore.LoadNoteJson(rootDir, notePath));

    public Task<string> notepadSaveNote(string json) => Task.Run(() => NotepadStore.SaveNoteJson(json));

    public Task<string> notepadCreateNote(string rootDir, string parentDir, string name) => Task.Run(() => NotepadStore.CreateNote(rootDir, parentDir, name));

    public Task<string> notepadCreateNoteFromClipboard(string rootDir, string parentDir) => NotepadStore.CreateNoteFromClipboardAsync(rootDir, parentDir);

    public Task<string> notepadImageNoteInfo(string rootDir, string imagePath) => Task.Run(() => NotepadStore.GetImageNoteInfo(rootDir, imagePath));

    public Task<string> notepadEnsureImageNote(string rootDir, string imagePath) => Task.Run(() => NotepadStore.EnsureImageNote(rootDir, imagePath, plainText: false));

    public Task<string> notepadEnsurePlainImageNote(string rootDir, string imagePath) => Task.Run(() => NotepadStore.EnsureImageNote(rootDir, imagePath, plainText: true));

    public Task<string> notepadCreateFolder(string rootDir, string parentDir, string name) => Task.Run(() => NotepadStore.CreateFolder(rootDir, parentDir, name));

    public Task<string> notepadCreateAlbum(string rootDir, string parentDir, string name) => Task.Run(() => NotepadStore.CreateAlbum(rootDir, parentDir, name));

    public Task<string> notepadRenameItem(string rootDir, string targetPath, string newName) => Task.Run(() => NotepadStore.RenameItem(rootDir, targetPath, newName));

    public Task<string> notepadMoveItem(string rootDir, string sourcePath, string destFolderPath) => Task.Run(() => NotepadStore.MoveItem(rootDir, sourcePath, destFolderPath));

    public Task<string> notepadDeleteItem(string rootDir, string targetPath) => Task.Run(() => NotepadStore.DeleteItem(rootDir, targetPath));

    public Task<string> notepadGetLinks(string rootDir) => Task.Run(() => NotepadStore.GetLinksJson(rootDir));

    public Task<string> notepadLinkNotes(string rootDir, string leftNotePath, string rightNotePath) => Task.Run(() => NotepadStore.LinkNotes(rootDir, leftNotePath, rightNotePath));

    public Task<string> notepadUnlinkNote(string rootDir, string notePath) => Task.Run(() => NotepadStore.UnlinkNote(rootDir, notePath));

    public Task<string> notepadClearNote(string rootDir, string notePath) => Task.Run(() => NotepadStore.ClearNote(rootDir, notePath));

    public Task<string> notepadOpenFolder(string rootDir, string notePath) => Task.Run(() => NotepadStore.OpenNoteFolder(rootDir, notePath));

    public Task<string> notepadGetCopyPath(string rootDir, string targetPath) => Task.Run(() => NotepadStore.GetCopyPath(rootDir, targetPath));

    public Task<string> notepadPasteImage(string rootDir, string notePath) => NotepadStore.PasteImage(rootDir, notePath);

    public Task<string> notepadLoadImageAnnotations(string rootDir, string notePath, string fileOrPath) =>
        Task.Run(() => NotepadStore.LoadImageAnnotations(rootDir, notePath, fileOrPath));

    public Task<string> notepadSaveImageAnnotations(string rootDir, string notePath, string fileOrPath, string dataJson) =>
        Task.Run(() => NotepadStore.SaveImageAnnotations(rootDir, notePath, fileOrPath, dataJson));

    public Task<string> notepadApplyImageEdits(string rootDir, string notePath, string fileOrPath, string base64) =>
        Task.Run(() => NotepadStore.ApplyImageEdits(rootDir, notePath, fileOrPath, base64));

    public Task<string> notepadSaveImageData(string rootDir, string notePath, string base64) => Task.Run(() => NotepadStore.SaveImageData(rootDir, notePath, base64));

    public Task<string> notepadCopyImage(string rootDir, string notePath, string fileOrPath) => NotepadStore.CopyImage(rootDir, notePath, fileOrPath);

    public Task<string> notepadCopyMixed(string json) => NotepadStore.CopyMixed(json);

    public Task<string> notepadSetInternalClipboard(string json) => NotepadStore.SetInternalClipboardAsync(json);

    public Task<string> notepadPasteInternalClipboard(string rootDir, string notePath) => Task.Run(() => NotepadStore.PasteInternalClipboard(rootDir, notePath));

    public Task<string> notepadOpenPopup(string rootDir, string notePath)
    {
        var dispatcher = System.Windows.Application.Current?.Dispatcher;
        if (dispatcher == null)
            return Task.FromResult(Json(new { ok = false }));

        return dispatcher.InvokeAsync(() =>
        {
            try
            {
                NotepadWindow.OpenOrFocus(rootDir, notePath);
                return Json(new { ok = true });
            }
            catch (Exception ex)
            {
                return Json(new { ok = false, reason = ex.Message });
            }
        }).Task;
    }

    public Task<string> notepadSetWindowTopmost(string windowId, bool topmost)
    {
        var dispatcher = System.Windows.Application.Current?.Dispatcher;
        if (dispatcher == null)
            return Task.FromResult(Json(new { ok = false }));

        return dispatcher.InvokeAsync(() =>
        {
            var ok = NotepadWindow.SetTopmostById(windowId, topmost);
            return Json(new { ok, topmost });
        }).Task;
    }

    private static string RevealInExplorer(string path)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(path))
                return "missing";
            var full = Path.GetFullPath(path);
            if (File.Exists(full))
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = "explorer.exe",
                    Arguments = "/select,\"" + full.Replace("\"", "") + "\"",
                    UseShellExecute = true
                });
                return "ok";
            }
            if (Directory.Exists(full))
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = "explorer.exe",
                    Arguments = "\"" + full.Replace("\"", "") + "\"",
                    UseShellExecute = true
                });
                return "ok";
            }
            return "missing";
        }
        catch
        {
            return "error";
        }
    }

    private static string NeighborImage(string directoryPath, int direction)
    {
        if (direction != 1 && direction != -1)
            return Json(new { });

        string current;
        try
        {
            current = PathUtil.NormalizeDirectory(directoryPath);
        }
        catch
        {
            return Json(new { });
        }

        var parent = PathUtil.Parent(current);
        if (string.IsNullOrEmpty(parent) || !Directory.Exists(parent))
            return Json(new { });

        List<string> siblings;
        try
        {
            siblings = Directory.EnumerateDirectories(parent).ToList();
        }
        catch
        {
            return Json(new { });
        }

        siblings.Sort((a, b) => PathUtil.NaturalCompare(Path.GetFileName(a), Path.GetFileName(b)));
        var index = siblings.FindIndex(dir =>
            string.Equals(PathUtil.NormalizeDirectory(dir), current, StringComparison.OrdinalIgnoreCase));
        if (index < 0)
            return Json(new { });

        for (var i = index + direction; i >= 0 && i < siblings.Count; i += direction)
        {
            var image = EdgeImage(siblings[i], direction);
            if (image == null)
                continue;
            return Json(new
            {
                folder = PathUtil.NormalizeDirectory(siblings[i]),
                path = image,
                name = Path.GetFileName(image)
            });
        }

        return Json(new { });
    }

    private static string NeighborImageScoped(string directoryPath, int direction, string rootPath)
    {
        if (direction != 1 && direction != -1)
            return Json(new { });

        string current;
        string root;
        try
        {
            current = PathUtil.NormalizeDirectory(directoryPath);
            root = PathUtil.NormalizeDirectory(rootPath);
        }
        catch
        {
            return Json(new { });
        }

        if (!Directory.Exists(root))
            return Json(new { });

        var orderedDirs = new List<string>();
        CollectDirectoriesInOrder(root, orderedDirs);

        var index = orderedDirs.FindIndex(dir =>
            string.Equals(dir, current, StringComparison.OrdinalIgnoreCase));
        if (index < 0)
            return Json(new { });

        for (var i = index + direction; i >= 0 && i < orderedDirs.Count; i += direction)
        {
            var image = EdgeImage(orderedDirs[i], direction);
            if (image == null)
                continue;
            return Json(new
            {
                folder = orderedDirs[i],
                path = image,
                name = Path.GetFileName(image)
            });
        }

        return Json(new { });
    }

    private static void CollectDirectoriesInOrder(string dir, List<string> result)
    {
        string norm;
        try
        {
            norm = PathUtil.NormalizeDirectory(dir);
        }
        catch
        {
            return;
        }
        result.Add(norm);

        List<string> children;
        try
        {
            children = Directory.EnumerateDirectories(norm).ToList();
        }
        catch
        {
            return;
        }

        children.Sort((a, b) => PathUtil.NaturalCompare(Path.GetFileName(a), Path.GetFileName(b)));
        foreach (var child in children)
        {
            try
            {
                var info = new DirectoryInfo(child);
                if ((info.Attributes & FileAttributes.ReparsePoint) != 0)
                    continue;
                if (info.Name.EndsWith(".note", StringComparison.OrdinalIgnoreCase))
                    continue;
            }
            catch
            {
                continue;
            }
            CollectDirectoriesInOrder(child, result);
        }
    }

    private static string? EdgeImage(string directory, int direction)
    {
        var images = new List<string>();
        try
        {
            foreach (var file in Directory.EnumerateFiles(directory))
            {
                try
                {
                    if (PathUtil.IsImage(file))
                        images.Add(file);
                }
                catch
                {
                    // Skip a file that cannot be named.
                }
            }
        }
        catch
        {
            return null;
        }

        if (images.Count == 0)
            return null;
        images.Sort((a, b) => PathUtil.NaturalCompare(Path.GetFileName(a), Path.GetFileName(b)));
        return direction > 0 ? images[0] : images[^1];
    }

    private static string DeleteImage(string path)
    {
        string full;
        try
        {
            full = Path.GetFullPath(path);
        }
        catch
        {
            return Json(new { ok = false });
        }

        if (Directory.Exists(full))
        {
            if (PathUtil.IsRoot(full))
                return Json(new { ok = false });
            try
            {
                Microsoft.VisualBasic.FileIO.FileSystem.DeleteDirectory(
                    full,
                    Microsoft.VisualBasic.FileIO.UIOption.OnlyErrorDialogs,
                    Microsoft.VisualBasic.FileIO.RecycleOption.SendToRecycleBin);
                ImageTagStore.OnDirectoryDeleted(full);
                return Json(new { ok = true });
            }
            catch
            {
                return Json(new { ok = false });
            }
        }

        if (!File.Exists(full) || !PathUtil.IsBrowseMedia(full))
            return Json(new { ok = false });

        try
        {
            Microsoft.VisualBasic.FileIO.FileSystem.DeleteFile(
                full,
                Microsoft.VisualBasic.FileIO.UIOption.OnlyErrorDialogs,
                Microsoft.VisualBasic.FileIO.RecycleOption.SendToRecycleBin);
            ImageTagStore.OnFileDeleted(full);
            return Json(new { ok = true });
        }
        catch
        {
            return Json(new { ok = false });
        }
    }

    private static string ListDirectory(string path)
    {
        if (string.IsNullOrWhiteSpace(path))
            return Json(new { error = "missing", path = "" });

        string full;
        try
        {
            full = Path.GetFullPath(path);
        }
        catch
        {
            return Json(new { error = "missing", path });
        }

        var payload = new DirectoryPayload
        {
            Path = full,
            Name = PathUtil.DisplayName(full),
            IsRoot = PathUtil.IsRoot(full),
            Parent = PathUtil.Parent(full) ?? "",
            Crumbs = PathUtil.Crumbs(full).Select(crumb => new NamedPath(crumb.Name, crumb.Path)).ToList()
        };

        if (!Directory.Exists(full))
        {
            payload.Error = "missing";
            return Json(payload);
        }

        try
        {
            var insideAlbum = full.EndsWith(".photo-album", StringComparison.OrdinalIgnoreCase)
                || full.IndexOf(".photo-album" + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) >= 0;
            var folders = new List<NamedPath>();
            foreach (var directory in Directory.EnumerateDirectories(full))
            {
                try
                {
                    var dirName = Path.GetFileName(directory);
                    if (insideAlbum && dirName.EndsWith(".note", StringComparison.OrdinalIgnoreCase))
                        continue;
                    folders.Add(new NamedPath(dirName, directory));
                }
                catch
                {
                    // Skip entries that disappear while the folder is being read.
                }
            }

            var images = new List<NamedPath>();
            var audios = new List<NamedPath>();
            var videos = new List<NamedPath>();
            foreach (var file in Directory.EnumerateFiles(full))
            {
                try
                {
                    if (PathUtil.IsImage(file))
                        images.Add(new NamedPath(Path.GetFileName(file), file));
                    else if (!insideAlbum && PathUtil.IsAudio(file))
                        audios.Add(new NamedPath(Path.GetFileName(file), file));
                    else if (!insideAlbum && PathUtil.IsVideo(file))
                        videos.Add(new NamedPath(Path.GetFileName(file), file));
                }
                catch
                {
                    // Skip a file that cannot be named.
                }
            }

            folders.Sort((a, b) => PathUtil.NaturalCompare(a.Name, b.Name));
            images.Sort((a, b) => PathUtil.NaturalCompare(a.Name, b.Name));
            audios.Sort((a, b) => PathUtil.NaturalCompare(a.Name, b.Name));
            videos.Sort((a, b) => PathUtil.NaturalCompare(a.Name, b.Name));
            payload.Folders = folders;
            payload.Images = images;
            payload.Audios = audios;
            payload.Videos = videos;
            return Json(payload);
        }
        catch (UnauthorizedAccessException)
        {
            payload.Error = "denied";
            return Json(payload);
        }
        catch (Exception)
        {
            payload.Error = "denied";
            return Json(payload);
        }
    }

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

    private static string DetectFolderKind(string folderPath)
    {
        if (string.IsNullOrWhiteSpace(folderPath))
            return Json(new { audio = 0, video = 0, image = 0 });

        string full;
        try
        {
            full = PathUtil.NormalizeDirectory(folderPath);
        }
        catch
        {
            return Json(new { audio = 0, video = 0, image = 0 });
        }

        if (!Directory.Exists(full))
            return Json(new { audio = 0, video = 0, image = 0 });

        int audio = 0;
        int video = 0;
        int image = 0;
        try
        {
            var options = new EnumerationOptions
            {
                RecurseSubdirectories = true,
                IgnoreInaccessible = true,
                AttributesToSkip = FileAttributes.ReparsePoint,
                ReturnSpecialDirectories = false
            };
            foreach (var file in Directory.EnumerateFiles(full, "*", options))
            {
                if (PathUtil.IsAudio(file))
                    audio++;
                else if (PathUtil.IsVideo(file))
                    video++;
                else if (PathUtil.IsImage(file))
                    image++;
            }
        }
        catch
        {
            return Json(new { audio, video, image });
        }

        return Json(new { audio, video, image });
    }

    private static string Json<T>(T value) => JsonSerializer.Serialize(value, Options);

    private sealed class DirectoryPayload
    {
        public string? Error { get; set; }
        public string Path { get; set; } = "";
        public string Name { get; set; } = "";
        public bool IsRoot { get; set; }
        public string Parent { get; set; } = "";
        public List<NamedPath> Crumbs { get; set; } = [];
        public List<NamedPath> Folders { get; set; } = [];
        public List<NamedPath> Images { get; set; } = [];
        public List<NamedPath> Audios { get; set; } = [];
        public List<NamedPath> Videos { get; set; } = [];
    }

    private sealed class NamedPath
    {
        public NamedPath()
        {
        }

        public NamedPath(string name, string path)
        {
            Name = name;
            Path = path;
        }

        public string Name { get; set; } = "";
        public string Path { get; set; } = "";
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
