using System.Diagnostics;
using System.Windows;
using Dict;

namespace Viewer.Host;

internal static class DictionaryService
{
    public sealed record BuildingJob(string Id, string Name);

    private static readonly DictCatalog Catalog = new(AppPaths.DictsDir);
    private static readonly SemaphoreSlim BuildGate = new(1, 1);
    private static readonly object StateGate = new();
    private static readonly List<BuildingJob> Building = [];
    private static string _lastError = "";
    private static int _bootstrapped;
    private static FileSystemWatcher? _watcher;
    private static System.Threading.Timer? _watchDebounce;

    public static event Action? Changed;

    public static bool IsReady => Catalog.IsReady;

    public static void StartBootstrap()
    {
        if (Interlocked.Exchange(ref _bootstrapped, 1) != 0)
            return;

        StartDirectoryWatcher();

        var rawFiles = EnumerateDefaultRawFiles();
        var bootstrapped = SettingsStore.ReadBootstrappedDefaultDicts()
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        bool bootstrappedUpdated = false;
        var missing = new List<string>();
        var currentDefaultIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var raw in rawFiles)
        {
            string id = DictStore.ResolveTargetId(raw);
            currentDefaultIds.Add(id);
            if (bootstrapped.Contains(id))
                continue;

            bootstrapped.Add(id);
            bootstrappedUpdated = true;

            string targetDb = Path.Combine(AppPaths.DictsDir, id + ".db");
            if (!File.Exists(targetDb))
                missing.Add(raw);
        }

        if (bootstrapped.RemoveWhere(id => !currentDefaultIds.Contains(id)) > 0)
            bootstrappedUpdated = true;

        if (bootstrappedUpdated)
            SettingsStore.SaveBootstrappedDefaultDicts(bootstrapped);

        if (missing.Count > 0)
            EnqueueBuilds(missing);
    }

    public static object ListState()
    {
        var dictionaries = Catalog.List();
        List<BuildingJob> building;
        string error;
        lock (StateGate)
        {
            building = [.. Building];
            error = _lastError;
        }
        int missingDefaultsCount = CountMissingDefaults(dictionaries, building);
        return new { dictionaries, building, lastError = error, missingDefaultsCount };
    }

    public static EnableState SetEnabled(IReadOnlyList<string> ids) => Catalog.SetEnabled(ids);

    public static IReadOnlyList<LineWords> Analyze(IReadOnlyList<(int Index, string Text)> lines) => Catalog.Analyze(lines);

    public static WordDetail LookupDetail(string surface, string baseForm, string reading) =>
        Catalog.LookupDetail(surface, baseForm, reading);

    public static async Task<object> RemoveAsync(string id)
    {
        if (!IsSafeId(id))
            return new { ok = false, error = "invalid_id" };

        lock (StateGate)
        {
            if (Building.Any(item => string.Equals(item.Id, id, StringComparison.OrdinalIgnoreCase)))
                return new { ok = false, error = "building" };
        }

        await BuildGate.WaitAsync().ConfigureAwait(false);
        try
        {
            var enabled = Catalog.List()
                .Where(d => d.Enabled)
                .Select(d => d.Id)
                .ToList();
            if (enabled.Any(item => string.Equals(item, id, StringComparison.OrdinalIgnoreCase)))
            {
                var without = enabled
                    .Where(item => !string.Equals(item, id, StringComparison.OrdinalIgnoreCase))
                    .ToList();
                var state = Catalog.SetEnabled(without);
                SettingsStore.SaveEnabledDictionaries(state.Enabled);
            }

            Catalog.Invalidate(id);

            string basePath = Path.Combine(AppPaths.DictsDir, id + ".db");
            foreach (var suffix in new[] { "", "-wal", "-shm", "-journal" })
            {
                string path = basePath + suffix;
                if (File.Exists(path))
                    File.Delete(path);
            }

            lock (StateGate)
                _lastError = "";
            NotifyChanged();
            return new { ok = true };
        }
        catch (Exception ex)
        {
            lock (StateGate)
                _lastError = ex.Message;
            NotifyChanged();
            return new { ok = false, error = ex.Message };
        }
        finally
        {
            BuildGate.Release();
        }
    }

    public static object RestoreDefaults()
    {
        var rawFiles = EnumerateDefaultRawFiles();
        if (rawFiles.Count == 0)
            return new { started = 0 };

        var missing = new List<string>();
        foreach (var raw in rawFiles)
        {
            string id = DictStore.ResolveTargetId(raw);
            string targetDb = Path.Combine(AppPaths.DictsDir, id + ".db");
            if (!File.Exists(targetDb))
                missing.Add(raw);
        }

        int started = missing.Count > 0 ? EnqueueBuilds(missing) : 0;
        return new { started };
    }

    public static object OpenDictsFolder()
    {
        try
        {
            Directory.CreateDirectory(AppPaths.DictsDir);
            Process.Start(new ProcessStartInfo("explorer.exe", AppPaths.DictsDir)
            {
                UseShellExecute = true
            });
            return new { ok = true };
        }
        catch (Exception ex)
        {
            return new { ok = false, error = ex.Message };
        }
    }

    public static Task<object> PickAndImportAsync()
    {
        var dispatcher = Application.Current?.Dispatcher;
        if (dispatcher == null)
            return Task.FromResult<object>(new { started = 0 });

        return dispatcher.InvokeAsync<object>(() =>
        {
            try
            {
                var dialog = new Microsoft.Win32.OpenFileDialog
                {
                    Title = Localizer.T("lyrics.dictImportTitle"),
                    Multiselect = true,
                    Filter = Localizer.T("lyrics.dictImportFilter")
                };
                var owner = Application.Current?.MainWindow;
                var ok = owner != null ? dialog.ShowDialog(owner) : dialog.ShowDialog();
                if (ok != true || dialog.FileNames == null || dialog.FileNames.Length == 0)
                    return new { started = 0 };

                int started = EnqueueBuilds(dialog.FileNames);
                return new { started };
            }
            catch (Exception ex)
            {
                lock (StateGate)
                    _lastError = ex.Message;
                NotifyChanged();
                return new { started = 0, error = ex.Message };
            }
        }).Task;
    }

    public static int EnqueueBuilds(IEnumerable<string> filePaths)
    {
        var jobs = new List<(string Path, BuildingJob Job)>();
        lock (StateGate)
        {
            foreach (var raw in filePaths)
            {
                if (string.IsNullOrWhiteSpace(raw) || !File.Exists(raw))
                    continue;
                string id = DictStore.ResolveTargetId(raw);
                if (Building.Any(item => string.Equals(item.Id, id, StringComparison.OrdinalIgnoreCase)))
                    continue;
                var job = new BuildingJob(id, Path.GetFileName(raw));
                Building.Add(job);
                jobs.Add((raw, job));
            }

            if (jobs.Count > 0)
                _lastError = "";
        }

        if (jobs.Count == 0)
            return 0;

        NotifyChanged();
        foreach (var (path, job) in jobs)
            _ = Task.Run(() => RunBuildAsync(path, job));

        return jobs.Count;
    }

    private static async Task RunBuildAsync(string sourcePath, BuildingJob job)
    {
        await BuildGate.WaitAsync().ConfigureAwait(false);
        try
        {
            var wasEnabled = Catalog.List()
                .Where(d => d.Enabled)
                .Select(d => d.Id)
                .ToList();
            bool needReopen = wasEnabled.Any(id => string.Equals(id, job.Id, StringComparison.OrdinalIgnoreCase));
            if (needReopen)
            {
                var without = wasEnabled
                    .Where(id => !string.Equals(id, job.Id, StringComparison.OrdinalIgnoreCase))
                    .ToList();
                Catalog.SetEnabled(without);
            }

            DictStore.BuildFromRawFile(sourcePath, AppPaths.DictsDir, job.Id);
            Catalog.Invalidate(job.Id);

            if (needReopen)
                Catalog.SetEnabled(wasEnabled);
        }
        catch (Exception ex)
        {
            lock (StateGate)
                _lastError = $"{job.Name}: {ex.Message}";
        }
        finally
        {
            lock (StateGate)
                Building.RemoveAll(item => string.Equals(item.Id, job.Id, StringComparison.OrdinalIgnoreCase));
            BuildGate.Release();
            NotifyChanged();
        }
    }

    private static List<string> EnumerateDefaultRawFiles()
    {
        if (!Directory.Exists(AppPaths.DefaultDictsDir))
            return [];
        try
        {
            return Directory.EnumerateFiles(AppPaths.DefaultDictsDir)
                .Where(IsSupportedRawFile)
                .OrderBy(path => path, StringComparer.OrdinalIgnoreCase)
                .ToList();
        }
        catch
        {
            return [];
        }
    }

    private static int CountMissingDefaults(IReadOnlyList<DictionaryInfo> existing, IReadOnlyList<BuildingJob> building)
    {
        var rawFiles = EnumerateDefaultRawFiles();
        if (rawFiles.Count == 0)
            return 0;

        var present = existing.Select(d => d.Id).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var inProgress = building.Select(b => b.Id).ToHashSet(StringComparer.OrdinalIgnoreCase);
        int missing = 0;
        foreach (var raw in rawFiles)
        {
            string id = DictStore.ResolveTargetId(raw);
            if (!present.Contains(id) && !inProgress.Contains(id))
                missing++;
        }
        return missing;
    }

    private static void StartDirectoryWatcher()
    {
        try
        {
            Directory.CreateDirectory(AppPaths.DictsDir);
            _watchDebounce = new System.Threading.Timer(_ => NotifyChanged(), null, Timeout.Infinite, Timeout.Infinite);
            var watcher = new FileSystemWatcher(AppPaths.DictsDir, "*.db")
            {
                NotifyFilter = NotifyFilters.FileName | NotifyFilters.LastWrite,
                IncludeSubdirectories = false,
                EnableRaisingEvents = true
            };
            FileSystemEventHandler onFsEvent = (_, _) => ScheduleWatchNotify();
            RenamedEventHandler onRenamed = (_, _) => ScheduleWatchNotify();
            watcher.Created += onFsEvent;
            watcher.Deleted += onFsEvent;
            watcher.Renamed += onRenamed;
            _watcher = watcher;
        }
        catch
        {
            // Directory watching is best-effort.
        }
    }

    private static void ScheduleWatchNotify()
    {
        try
        {
            _watchDebounce?.Change(250, Timeout.Infinite);
        }
        catch
        {
            // Ignore if already disposed.
        }
    }

    private static bool IsSupportedRawFile(string path)
    {
        string ext = Path.GetExtension(path);
        return ext.Equals(".zip", StringComparison.OrdinalIgnoreCase)
            || ext.Equals(".json", StringComparison.OrdinalIgnoreCase)
            || ext.Equals(".db", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsSafeId(string? id)
    {
        if (string.IsNullOrWhiteSpace(id) || id.Length > 80)
            return false;
        foreach (var ch in id)
        {
            if (char.IsAsciiLetterOrDigit(ch) || ch is '.' or '_' or '-')
                continue;
            return false;
        }
        return true;
    }

    private static void NotifyChanged()
    {
        try
        {
            Changed?.Invoke();
        }
        catch
        {
            // Ignore listener errors.
        }
    }

    public static void Dispose()
    {
        try { _watcher?.Dispose(); } catch { }
        _watcher = null;
        try { _watchDebounce?.Dispose(); } catch { }
        _watchDebounce = null;
        Catalog.Dispose();
    }
}
