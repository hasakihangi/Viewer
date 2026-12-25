using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;

namespace Viewer.Host;

internal sealed class TrayIcon : IDisposable
{
    private const uint NimAdd = 0x00000000;
    private const uint NimModify = 0x00000001;
    private const uint NimDelete = 0x00000002;
    private const uint NifMessage = 0x00000001;
    private const uint NifIcon = 0x00000002;
    private const uint NifTip = 0x00000004;

    private const int WmTrayCallback = 0x8000 + 0x101;
    private const int WmLButtonUp = 0x0202;
    private const int WmLButtonDblClk = 0x0203;
    private const int WmRButtonUp = 0x0205;
    private const int WmContextMenu = 0x007B;

    private const uint MfString = 0x00000000;
    private const uint MfSeparator = 0x00000800;
    private const uint TpmReturnCmd = 0x0100;
    private const uint TpmRightButton = 0x0002;
    private const uint TpmNonotify = 0x0080;

    private const uint CmdShow = 1001;
    private const uint CmdExit = 1002;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct NotifyIconData
    {
        public uint cbSize;
        public IntPtr hWnd;
        public uint uID;
        public uint uFlags;
        public uint uCallbackMessage;
        public IntPtr hIcon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)]
        public string szTip;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Win32Point
    {
        public int X;
        public int Y;
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern bool Shell_NotifyIconW(uint dwMessage, ref NotifyIconData lpData);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern uint RegisterWindowMessageW(string lpString);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool DestroyIcon(IntPtr hIcon);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr CreatePopupMenu();

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool AppendMenuW(IntPtr hMenu, uint uFlags, UIntPtr uIDNewItem, string? lpNewItem);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool DestroyMenu(IntPtr hMenu);

    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out Win32Point lpPoint);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern uint TrackPopupMenuEx(IntPtr hMenu, uint uFlags, int x, int y, IntPtr hwnd, IntPtr lptpm);

    [DllImport("user32.dll")]
    private static extern bool PostMessageW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    private readonly Window _window;
    private readonly Action _onOpen;
    private readonly Action _onExit;
    private readonly uint _taskbarCreatedMsg;

    private HwndSource? _hwndSource;
    private IntPtr _hwnd;
    private IntPtr _hIcon;
    private bool _added;
    private bool _disposed;

    public TrayIcon(Window window, Action onOpen, Action onExit)
    {
        _window = window;
        _onOpen = onOpen;
        _onExit = onExit;
        _taskbarCreatedMsg = RegisterWindowMessageW("TaskbarCreated");

        var handle = new WindowInteropHelper(window).Handle;
        if (handle != IntPtr.Zero)
            Attach(handle);
        else
            window.SourceInitialized += OnSourceInitialized;
    }

    private void OnSourceInitialized(object? sender, EventArgs e)
    {
        _window.SourceInitialized -= OnSourceInitialized;
        if (_disposed)
            return;
        var handle = new WindowInteropHelper(_window).Handle;
        if (handle != IntPtr.Zero)
            Attach(handle);
    }

    private void Attach(IntPtr hwnd)
    {
        _hwnd = hwnd;
        _hwndSource = HwndSource.FromHwnd(hwnd);
        _hwndSource?.AddHook(WndProc);
        EnsureIconAdded();
    }

    private void EnsureIconAdded()
    {
        if (_disposed || _hwnd == IntPtr.Zero)
            return;

        ReplaceIconHandle();
        var data = BuildData(NifMessage | NifIcon | NifTip);
        _added = Shell_NotifyIconW(NimAdd, ref data);
    }

    public void UpdateIcon()
    {
        if (_disposed || _hwnd == IntPtr.Zero)
            return;

        ReplaceIconHandle();
        if (!_added)
        {
            var addData = BuildData(NifMessage | NifIcon | NifTip);
            _added = Shell_NotifyIconW(NimAdd, ref addData);
            return;
        }

        var data = BuildData(NifIcon | NifTip);
        Shell_NotifyIconW(NimModify, ref data);
    }

    private void ReplaceIconHandle()
    {
        var old = _hIcon;
        _hIcon = AppIcon.CreateTrayHIcon();
        if (old != IntPtr.Zero && old != _hIcon)
            DestroyIcon(old);
    }

    private NotifyIconData BuildData(uint flags)
    {
        return new NotifyIconData
        {
            cbSize = (uint)Marshal.SizeOf<NotifyIconData>(),
            hWnd = _hwnd,
            uID = 1,
            uFlags = flags,
            uCallbackMessage = WmTrayCallback,
            hIcon = _hIcon,
            szTip = "Viewer"
        };
    }

    private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (_disposed)
            return IntPtr.Zero;

        if (_taskbarCreatedMsg != 0 && (uint)msg == _taskbarCreatedMsg)
        {
            _added = false;
            EnsureIconAdded();
            return IntPtr.Zero;
        }

        if (msg == WmTrayCallback)
        {
            var evt = lParam.ToInt32() & 0xFFFF;
            if (evt == WmLButtonUp || evt == WmLButtonDblClk)
            {
                handled = true;
                _window.Dispatcher.InvokeAsync(_onOpen);
            }
            else if (evt == WmRButtonUp || evt == WmContextMenu)
            {
                handled = true;
                _window.Dispatcher.InvokeAsync(ShowContextMenu);
            }
        }

        return IntPtr.Zero;
    }

    private void ShowContextMenu()
    {
        if (_disposed || _hwnd == IntPtr.Zero)
            return;

        var menu = CreatePopupMenu();
        if (menu == IntPtr.Zero)
            return;

        try
        {
            AppendMenuW(menu, MfString, new UIntPtr(CmdShow), Localizer.T("tray.show"));
            AppendMenuW(menu, MfSeparator, UIntPtr.Zero, null);
            AppendMenuW(menu, MfString, new UIntPtr(CmdExit), Localizer.T("tray.exit"));

            GetCursorPos(out var pt);
            SetForegroundWindow(_hwnd);
            var cmd = TrackPopupMenuEx(
                menu,
                TpmReturnCmd | TpmRightButton | TpmNonotify,
                pt.X,
                pt.Y,
                _hwnd,
                IntPtr.Zero);
            PostMessageW(_hwnd, 0, IntPtr.Zero, IntPtr.Zero);

            if (cmd == CmdShow)
                _onOpen();
            else if (cmd == CmdExit)
                _onExit();
        }
        finally
        {
            DestroyMenu(menu);
        }
    }

    public void Dispose()
    {
        if (_disposed)
            return;
        _disposed = true;
        _window.SourceInitialized -= OnSourceInitialized;

        if (_hwndSource != null)
        {
            _hwndSource.RemoveHook(WndProc);
            _hwndSource = null;
        }

        if (_added && _hwnd != IntPtr.Zero)
        {
            var data = BuildData(0);
            Shell_NotifyIconW(NimDelete, ref data);
            _added = false;
        }

        if (_hIcon != IntPtr.Zero)
        {
            DestroyIcon(_hIcon);
            _hIcon = IntPtr.Zero;
        }
    }
}
