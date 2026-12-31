using System.IO;
using Microsoft.Win32;

namespace Viewer.Host;

internal static class AutoStart
{
    private const string RunSubKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string StartupApprovedSubKey = @"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
    private const string ValueName = "Viewer";

    public static bool IsEnabled()
    {
        try
        {
            using var runKey = Registry.CurrentUser.OpenSubKey(RunSubKey, writable: false);
            var raw = runKey?.GetValue(ValueName) as string;
            if (string.IsNullOrWhiteSpace(raw))
                return false;

            using var approvedKey = Registry.CurrentUser.OpenSubKey(StartupApprovedSubKey, writable: false);
            if (approvedKey?.GetValue(ValueName) is byte[] state && state.Length > 0)
            {
                // Windows StartupApproved: 0x02 / 0x06 = enabled; 0x03 / 0x07 = disabled by user in Task Manager.
                if ((state[0] & 0x01) == 1)
                    return false;
            }

            return true;
        }
        catch
        {
            return false;
        }
    }

    public static bool SetEnabled(bool enabled)
    {
        try
        {
            using var runKey = Registry.CurrentUser.OpenSubKey(RunSubKey, writable: true)
                ?? Registry.CurrentUser.CreateSubKey(RunSubKey, writable: true);
            if (runKey == null)
                return false;

            if (enabled)
            {
                var exePath = Environment.ProcessPath;
                if (string.IsNullOrWhiteSpace(exePath) || !File.Exists(exePath))
                    return false;

                runKey.SetValue(ValueName, $"\"{exePath}\"", RegistryValueKind.String);

                try
                {
                    using var approvedKey = Registry.CurrentUser.OpenSubKey(StartupApprovedSubKey, writable: true);
                    approvedKey?.DeleteValue(ValueName, throwOnMissingValue: false);
                }
                catch
                {
                    // Non-fatal if StartupApproved key doesn't exist or cannot be modified.
                }
            }
            else
            {
                runKey.DeleteValue(ValueName, throwOnMissingValue: false);
            }

            return true;
        }
        catch
        {
            return false;
        }
    }
}
