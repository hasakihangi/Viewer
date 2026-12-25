using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Viewer.Host;

internal static class KeybindingsStore
{
    public static string LoadJson()
    {
        var merged = new JsonObject();
        MergeFromFile(AppPaths.BundledKeybindingsFile, merged);
        MergeFromFile(AppPaths.KeybindingsFile, merged);
        return merged.ToJsonString();
    }

    private static void MergeFromFile(string path, JsonObject target)
    {
        if (!File.Exists(path))
            return;

        try
        {
            var raw = File.ReadAllText(path);
            if (JsonNode.Parse(raw) is not JsonObject obj)
                return;

            MergeObject(target, obj);
        }
        catch
        {
            // Ignore malformed keybindings override.
        }
    }

    private static void MergeObject(JsonObject target, JsonObject source)
    {
        foreach (var kv in source)
        {
            if (string.IsNullOrWhiteSpace(kv.Key) || kv.Value is null)
                continue;

            if (kv.Value is JsonObject srcChild && target[kv.Key] is JsonObject dstChild)
            {
                MergeObject(dstChild, srcChild);
                continue;
            }

            target[kv.Key] = kv.Value.DeepClone();
        }
    }
}
