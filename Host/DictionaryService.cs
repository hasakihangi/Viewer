using System.Windows;
using JpDict;

namespace Viwer.Host;

internal static class DictionaryService
{
    public sealed record BuildingJob(string Id, string Name);

    private static readonly DictionaryCatalog Catalog = new(AppPaths.DictsDir);
    private static readonly SemaphoreSlim BuildGate = new(1, 1);
    private static readonly object StateGate = new();
    private static readonly List<BuildingJob> Building = [];
    private static string _lastError = "";
    private static int _bootstrapped;

    public static event Action? Changed;

    public static bool IsReady => Catalog.IsReady;

    public static void StartBootstrap()
    {
        if (Interlocked.Exchange(ref _bootstrapped, 1) != 0)
            return;

        if (!Directory.Exists(AppPaths.BundledRawDictsDir))
            return;

        List<string> rawFiles;
        try
        {
            rawFiles = Directory.EnumerateFiles(AppPaths.BundledRawDictsDir)
                .Where(IsSupportedRawFile)
                .OrderBy(path => path, StringComparer.OrdinalIgnoreCase)
                .ToList();
        }
        catch
        {
            return;
        }

        var missing = new List<string>();
        foreach (var raw in rawFiles)
        {
            string id = DictionaryStore.ResolveTargetId(raw);
            string targetDb = Path.Combine(AppPaths.DictsDir, id + ".db");
            if (!File.Exists(targetDb))
                missing.Add(raw);
        }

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
        return new { dictionaries, building, lastError = error };
    }

    public static EnableState SetEnabled(IReadOnlyList<string> ids) => Catalog.SetEnabled(ids);

    public static IReadOnlyList<LineWords> Analyze(IReadOnlyList<(int Index, string Text)> lines) => Catalog.Analyze(lines);

    public static WordDetail LookupDetail(string surface, string baseForm, string reading) =>
        Catalog.LookupDetail(surface, baseForm, reading);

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
                string id = DictionaryStore.ResolveTargetId(raw);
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

            DictionaryStore.BuildFromRawFile(sourcePath, AppPaths.DictsDir, job.Id);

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

    private static bool IsSupportedRawFile(string path)
    {
        string ext = Path.GetExtension(path);
        return ext.Equals(".zip", StringComparison.OrdinalIgnoreCase)
            || ext.Equals(".json", StringComparison.OrdinalIgnoreCase);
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
        Catalog.Dispose();
    }
}
