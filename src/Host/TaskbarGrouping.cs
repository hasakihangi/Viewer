using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;

namespace Viewer.Host;

internal enum WindowTaskbarRole
{
    Main,
    Notepad
}

internal static class TaskbarGrouping
{
    private static readonly Guid IidPropertyStore = new("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
    private static readonly PropertyKey PkeyAppUserModelId = new(new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), 5);
    private static readonly ConditionalWeakTable<Window, WindowRoleHolder> Holders = new();

    public static event Action? Changed;

    public static bool IsSeparated => SettingsStore.ReadSeparateNotepadTaskbar();

    public static void SetSeparated(bool separated)
    {
        SettingsStore.SaveSeparateNotepadTaskbar(separated);
        Changed?.Invoke();
    }

    public static void ApplyTo(Window window, WindowTaskbarRole role)
    {
        var holder = Holders.GetOrCreateValue(window);
        holder.Role = role;
        if (!holder.Hooked)
        {
            holder.Hooked = true;
            window.SourceInitialized += (_, _) => ApplyWindowAppId(window, holder.Role);
        }

        ApplyWindowAppId(window, role);
    }

    private static void ApplyWindowAppId(Window window, WindowTaskbarRole role)
    {
        var hwnd = new WindowInteropHelper(window).Handle;
        if (hwnd == IntPtr.Zero)
            return;

        var separated = IsSeparated;
        var appId = separated
            ? (role == WindowTaskbarRole.Notepad ? "Viewer.Notepad" : "Viewer.Main")
            : null;

        try
        {
            var iid = IidPropertyStore;
            var hr = SHGetPropertyStoreForWindow(hwnd, ref iid, out var store);
            if (hr != 0 || store == null)
                return;

            try
            {
                var key = PkeyAppUserModelId;
                var pv = appId != null ? PropVariant.FromString(appId) : PropVariant.Empty();
                try
                {
                    store.SetValue(ref key, ref pv);
                    store.Commit();
                }
                finally
                {
                    PropVariantClear(ref pv);
                }
            }
            finally
            {
                Marshal.ReleaseComObject(store);
            }
        }
        catch
        {
            // Ignore shell property store failures on unsupported hosts.
        }
    }

    [DllImport("shell32.dll")]
    private static extern int SHGetPropertyStoreForWindow(
        IntPtr hwnd,
        ref Guid riid,
        [MarshalAs(UnmanagedType.Interface)] out IPropertyStore propertyStore);

    [DllImport("ole32.dll")]
    private static extern int PropVariantClear(ref PropVariant pvar);

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    private struct PropertyKey
    {
        public Guid fmtid;
        public uint pid;

        public PropertyKey(Guid fmtid, uint pid)
        {
            this.fmtid = fmtid;
            this.pid = pid;
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PropVariant
    {
        public ushort vt;
        public ushort wReserved1;
        public ushort wReserved2;
        public ushort wReserved3;
        public IntPtr p;
        public IntPtr p2;

        public static PropVariant Empty() => new() { vt = 0 };

        public static PropVariant FromString(string value) => new()
        {
            vt = 31, // VT_LPWSTR
            p = Marshal.StringToCoTaskMemUni(value)
        };
    }

    [ComImport]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    [Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
    private interface IPropertyStore
    {
        int GetCount(out uint cProps);
        int GetAt(uint iProp, out PropertyKey pkey);
        int GetValue(ref PropertyKey key, out PropVariant pv);
        int SetValue(ref PropertyKey key, ref PropVariant pv);
        int Commit();
    }

    private sealed class WindowRoleHolder
    {
        public bool Hooked { get; set; }
        public WindowTaskbarRole Role { get; set; }
    }
}
