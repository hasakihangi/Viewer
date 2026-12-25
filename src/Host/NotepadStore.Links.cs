using System.IO;
using System.Text.Json;

namespace Viewer.Host;

internal static partial class NotepadStore
{
    private const string NoteDataDirName = ".note-data";
    private const string LinksFileName = "links.json";

    private sealed class LinksFileModel
    {
        public int Version { get; set; } = 1;
        public List<List<string>> Pairs { get; set; } = [];
    }

    private static string GetNoteDataDir(string root) =>
        Path.Combine(root, NoteDataDirName);

    private static string GetLinksFilePath(string root) =>
        Path.Combine(GetNoteDataDir(root), LinksFileName);

    private static string NormalizeRelPath(string raw) =>
        (raw ?? "").Trim().Replace('\\', '/').Trim('/');

    private static bool TryToRelativePath(string root, string fullPath, out string relPath)
    {
        relPath = "";
        try
        {
            var rel = Path.GetRelativePath(root, fullPath);
            if (string.IsNullOrWhiteSpace(rel) || rel == "." || rel.StartsWith("..", StringComparison.Ordinal))
                return false;
            relPath = NormalizeRelPath(rel);
            return !string.IsNullOrEmpty(relPath);
        }
        catch
        {
            return false;
        }
    }

    private static string FromRelativePath(string root, string relPath) =>
        Path.GetFullPath(Path.Combine(root, relPath.Replace('/', Path.DirectorySeparatorChar)));

    private static List<(string Left, string Right)> ReadLinksLocked(string root)
    {
        var path = GetLinksFilePath(root);
        if (!File.Exists(path))
            return [];

        try
        {
            var raw = File.ReadAllText(path, Utf8NoBom);
            var model = JsonSerializer.Deserialize<LinksFileModel>(raw, Options);
            if (model?.Pairs == null)
                return [];

            var result = new List<(string Left, string Right)>();
            var used = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var pair in model.Pairs)
            {
                if (pair == null || pair.Count < 2)
                    continue;
                var left = NormalizeRelPath(pair[0]);
                var right = NormalizeRelPath(pair[1]);
                if (string.IsNullOrEmpty(left) || string.IsNullOrEmpty(right))
                    continue;
                if (string.Equals(left, right, StringComparison.OrdinalIgnoreCase))
                    continue;
                if (!used.Add(left) || !used.Add(right))
                    continue;
                result.Add((left, right));
            }
            return result;
        }
        catch
        {
            return [];
        }
    }

    private static void WriteLinksLocked(string root, List<(string Left, string Right)> pairs)
    {
        var dataDir = GetNoteDataDir(root);
        var path = GetLinksFilePath(root);

        if (pairs.Count == 0)
        {
            if (File.Exists(path))
            {
                try { File.Delete(path); } catch { }
            }
            return;
        }

        if (!Directory.Exists(dataDir))
        {
            var dirInfo = Directory.CreateDirectory(dataDir);
            try { dirInfo.Attributes |= FileAttributes.Hidden; } catch { }
        }

        var model = new LinksFileModel
        {
            Version = 1,
            Pairs = pairs.Select(p => new List<string> { p.Left, p.Right }).ToList()
        };
        var json = JsonSerializer.Serialize(model, new JsonSerializerOptions(Options) { WriteIndented = true });
        var temp = path + ".tmp";
        File.WriteAllText(temp, json, Utf8NoBom);
        File.Move(temp, path, overwrite: true);
    }

    public static string GetLinksJson(string? rootDir)
    {
        if (!TryNormalizeRoot(rootDir, out var root))
            return Fail("no-root");

        lock (Gate)
        {
            try
            {
                var rawPairs = ReadLinksLocked(root);
                var valid = new List<(string Left, string Right)>();
                var outPairs = new List<object>();
                var dirty = false;

                foreach (var (leftRel, rightRel) in rawPairs)
                {
                    var leftFull = FromRelativePath(root, leftRel);
                    var rightFull = FromRelativePath(root, rightRel);
                    if (!TryResolveInsideRoot(root, leftFull, out _)
                        || !TryResolveInsideRoot(root, rightFull, out _)
                        || !NoteExists(leftFull)
                        || !NoteExists(rightFull))
                    {
                        dirty = true;
                        continue;
                    }
                    valid.Add((leftRel, rightRel));
                    outPairs.Add(new { left = leftFull, right = rightFull });
                }

                if (dirty)
                    WriteLinksLocked(root, valid);

                return JsonSerializer.Serialize(new { ok = true, pairs = outPairs }, Options);
            }
            catch (Exception ex)
            {
                return Fail(ex.Message);
            }
        }
    }

    public static string LinkNotes(string? rootDir, string? leftNotePath, string? rightNotePath)
    {
        if (!TryResolveNotePath(rootDir, leftNotePath, out var root, out var fullLeft)
            || !TryResolveNotePath(rootDir, rightNotePath, out _, out var fullRight))
        {
            return Fail("invalid-path");
        }

        if (string.Equals(fullLeft, fullRight, StringComparison.OrdinalIgnoreCase))
            return Fail("same-note");

        if (!TryToRelativePath(root, fullLeft, out var relLeft)
            || !TryToRelativePath(root, fullRight, out var relRight))
        {
            return Fail("invalid-path");
        }

        lock (Gate)
        {
            try
            {
                if (!NoteExists(fullLeft) || !NoteExists(fullRight))
                    return Fail("missing-note");

                var pairs = ReadLinksLocked(root);
                pairs.RemoveAll(p =>
                    string.Equals(p.Left, relLeft, StringComparison.OrdinalIgnoreCase)
                    || string.Equals(p.Right, relLeft, StringComparison.OrdinalIgnoreCase)
                    || string.Equals(p.Left, relRight, StringComparison.OrdinalIgnoreCase)
                    || string.Equals(p.Right, relRight, StringComparison.OrdinalIgnoreCase));
                pairs.Add((relLeft, relRight));
                WriteLinksLocked(root, pairs);
            }
            catch (Exception ex)
            {
                return Fail(ex.Message);
            }
        }

        NotifyTreeChanged();
        return JsonSerializer.Serialize(new { ok = true, left = fullLeft, right = fullRight }, Options);
    }

    public static string UnlinkNote(string? rootDir, string? notePath)
    {
        if (!TryResolveNotePath(rootDir, notePath, out var root, out var fullNote))
            return Fail("invalid-path");

        if (!TryToRelativePath(root, fullNote, out var rel))
            return Fail("invalid-path");

        bool removed;
        lock (Gate)
        {
            try
            {
                var pairs = ReadLinksLocked(root);
                var countBefore = pairs.Count;
                pairs.RemoveAll(p =>
                    string.Equals(p.Left, rel, StringComparison.OrdinalIgnoreCase)
                    || string.Equals(p.Right, rel, StringComparison.OrdinalIgnoreCase));
                removed = pairs.Count != countBefore;
                if (removed)
                    WriteLinksLocked(root, pairs);
            }
            catch (Exception ex)
            {
                return Fail(ex.Message);
            }
        }

        if (removed)
            NotifyTreeChanged();
        return JsonSerializer.Serialize(new { ok = true, removed }, Options);
    }

    private static string RewriteRelativePath(string currentRel, string oldRel, string newRel, bool isFolder)
    {
        if (!isFolder)
        {
            return string.Equals(currentRel, oldRel, StringComparison.OrdinalIgnoreCase) ? newRel : currentRel;
        }
        if (string.Equals(currentRel, oldRel, StringComparison.OrdinalIgnoreCase))
            return newRel;
        var prefix = oldRel + "/";
        if (currentRel.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
            return newRel + currentRel[oldRel.Length..];
        return currentRel;
    }

    private static void SyncLinksOnPathChangedLocked(string root, string oldFullPath, string newFullPath, bool isFolder)
    {
        if (!File.Exists(GetLinksFilePath(root)))
            return;
        if (!TryToRelativePath(root, oldFullPath, out var oldRel)
            || !TryToRelativePath(root, newFullPath, out var newRel))
        {
            return;
        }

        var pairs = ReadLinksLocked(root);
        if (pairs.Count == 0)
            return;

        var changed = false;
        for (int i = 0; i < pairs.Count; i++)
        {
            var nextLeft = RewriteRelativePath(pairs[i].Left, oldRel, newRel, isFolder);
            var nextRight = RewriteRelativePath(pairs[i].Right, oldRel, newRel, isFolder);
            if (!string.Equals(nextLeft, pairs[i].Left, StringComparison.Ordinal)
                || !string.Equals(nextRight, pairs[i].Right, StringComparison.Ordinal))
            {
                pairs[i] = (nextLeft, nextRight);
                changed = true;
            }
        }

        if (changed)
            WriteLinksLocked(root, pairs);
    }

    private static void SyncLinksOnDeleteLocked(string root, string targetFullPath, bool isFolder)
    {
        if (!File.Exists(GetLinksFilePath(root)))
            return;
        if (!TryToRelativePath(root, targetFullPath, out var targetRel))
            return;

        var pairs = ReadLinksLocked(root);
        if (pairs.Count == 0)
            return;

        bool Matches(string rel)
        {
            if (string.Equals(rel, targetRel, StringComparison.OrdinalIgnoreCase))
                return true;
            return isFolder && rel.StartsWith(targetRel + "/", StringComparison.OrdinalIgnoreCase);
        }

        var before = pairs.Count;
        pairs.RemoveAll(p => Matches(p.Left) || Matches(p.Right));
        if (pairs.Count != before)
            WriteLinksLocked(root, pairs);
    }
}
