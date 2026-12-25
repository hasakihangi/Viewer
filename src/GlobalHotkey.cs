using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;

namespace Viewer;

internal sealed class GlobalHotkey : IDisposable
{
    private const int WmHotkey = 0x0312;
    private const uint ModAlt = 0x0001;
    private const uint ModNoRepeat = 0x4000;
    private const uint VkM = 0x4D;

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UnregisterHotKey(IntPtr hWnd, int id);

    private readonly int _id;
    private readonly Action _callback;
    private HwndSource? _source;
    private IntPtr _hwnd;
    private bool _registered;
    private bool _disposed;

    public GlobalHotkey(int id, Action callback)
    {
        _id = id;
        _callback = callback;
    }

    public bool Attach(Window window)
    {
        if (_disposed || _registered)
            return _registered;

        var helper = new WindowInteropHelper(window);
        if (helper.Handle == IntPtr.Zero)
            return false;

        _hwnd = helper.Handle;
        _source = HwndSource.FromHwnd(_hwnd);
        if (_source == null)
            return false;

        _source.AddHook(WndProc);
        _registered = RegisterHotKey(_hwnd, _id, ModAlt | ModNoRepeat, VkM);
        if (!_registered)
        {
            _source.RemoveHook(WndProc);
            _source = null;
            _hwnd = IntPtr.Zero;
        }
        return _registered;
    }

    private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg == WmHotkey && wParam.ToInt32() == _id)
        {
            handled = true;
            _callback();
        }
        return IntPtr.Zero;
    }

    public void Dispose()
    {
        if (_disposed)
            return;
        _disposed = true;
        if (_registered && _hwnd != IntPtr.Zero)
        {
            try { UnregisterHotKey(_hwnd, _id); } catch { }
        }
        _registered = false;
        if (_source != null)
        {
            try { _source.RemoveHook(WndProc); } catch { }
            _source = null;
        }
        _hwnd = IntPtr.Zero;
    }
}
