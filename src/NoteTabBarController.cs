using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Shapes;
using System.Windows.Shell;
using Microsoft.Web.WebView2.Wpf;
using Viewer.Host;

namespace Viewer;

internal sealed class NoteTabBarController
{
    private sealed record NoteTabItem(string Path, string Title, string Kind);

    private sealed record PendingTransfer(
        NoteTabBarController Source,
        NoteTabBarController? Target,
        List<string> Paths,
        int TargetIndex,
        Point? TearOffScreenPoint);

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT
    {
        public int X;
        public int Y;
    }

    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out POINT lpPoint);

    [DllImport("user32.dll")]
    private static extern IntPtr WindowFromPoint(POINT point);

    [DllImport("user32.dll")]
    private static extern IntPtr GetAncestor(IntPtr hwnd, uint gaFlags);

    [DllImport("user32.dll")]
    private static extern int GetWindowLong(IntPtr hwnd, int index);

    [DllImport("user32.dll")]
    private static extern int SetWindowLong(IntPtr hwnd, int index, int newStyle);

    private const uint GA_ROOT = 2;
    private const int GWL_EXSTYLE = -20;
    private const int WS_EX_TRANSPARENT = 0x00000020;
    private const int WS_EX_TOOLWINDOW = 0x00000080;
    private const int WS_EX_NOACTIVATE = 0x08000000;

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    };

    private const double ActiveTabHeight = 28;
    private const double ActiveTabRadius = 7;
    private static readonly Geometry AlbumIconGeometry = Geometry.Parse("M 1.5,2.5 H 11.5 A 1,1 0 0 1 12.5,3.5 V 9.5 A 1,1 0 0 1 11.5,10.5 H 1.5 A 1,1 0 0 1 0.5,9.5 V 3.5 A 1,1 0 0 1 1.5,2.5 Z M 2,9 L 4.8,6.2 L 6.8,8 L 8.5,6.4 L 11,9");
    private static readonly Geometry BrowseListIconGeometry = Geometry.Parse("M 1.2,3.4 A 1.1,1.1 0 0 1 2.3,2.3 H 5.0 L 6.2,3.6 H 11.7 A 1.1,1.1 0 0 1 12.8,4.7 V 9.8 A 1.1,1.1 0 0 1 11.7,10.9 H 2.3 A 1.1,1.1 0 0 1 1.2,9.8 Z");
    private static readonly Geometry AudioListIconGeometry = Geometry.Parse("M 5,10 V 2.8 L 11.5,1.5 V 8.8 M 5,10 A 1.6,1.6 0 1 1 3.4,8.4 A 1.6,1.6 0 0 1 5,10 Z M 11.5,8.8 A 1.6,1.6 0 1 1 9.9,7.2 A 1.6,1.6 0 0 1 11.5,8.8 Z");
    private static readonly Geometry VideoListIconGeometry = Geometry.Parse("M 1.4,2.8 H 12.6 A 1,1 0 0 1 13.6,3.8 V 10.2 A 1,1 0 0 1 12.6,11.2 H 1.4 A 1,1 0 0 1 0.4,10.2 V 3.8 A 1,1 0 0 1 1.4,2.8 Z M 5.8,5 L 9.8,7 L 5.8,9 Z");
    private static readonly Geometry LinkedNoteIconGeometry = Geometry.Parse("M 5.6,8.8 L 4.1,10.3 A 2.2,2.2 0 0 1 1.0,7.2 L 3.4,4.8 A 2.2,2.2 0 0 1 6.5,4.8 M 8.4,5.2 L 9.9,3.7 A 2.2,2.2 0 0 1 13.0,6.8 L 10.6,9.2 A 2.2,2.2 0 0 1 7.5,9.2 M 5.2,8.8 L 8.8,5.2");

    private static readonly List<NoteTabBarController> AllControllers = new();
    private static readonly Dictionary<string, PendingTransfer> PendingTransfers = new(StringComparer.Ordinal);

    private readonly Window _window;
    private readonly WebView2 _browser;
    private readonly Border _titleBarBorder;
    private readonly ScrollViewer _tabsScroll;
    private readonly StackPanel _tabsPanel;
    private readonly bool _closeWhenEmpty;

    private List<NoteTabItem> _noteTabs = new();
    private string _activeNoteTabPath = "";
    private string _rootDir = "";
    private int _dropIndicatorIndex = -1;
    private readonly HashSet<string> _selectedTabPaths = new(StringComparer.Ordinal);
    private string _selectionAnchorPath = "";

    // Drag state (only active on the source controller during a drag)
    private NoteTabItem? _pendingDragTab;
    private List<NoteTabItem> _draggingTabs = new();
    private POINT _dragStartScreen;
    private bool _isDragging;
    private Window? _dragGhost;
    private NoteTabBarController? _currentDropTarget;
    private int _currentDropIndex = -1;

    public NoteTabBarController(
        Window window,
        WebView2 browser,
        Border titleBarBorder,
        ScrollViewer tabsScroll,
        StackPanel tabsPanel,
        bool closeWhenEmpty)
    {
        _window = window;
        _browser = browser;
        _titleBarBorder = titleBarBorder;
        _tabsScroll = tabsScroll;
        _tabsPanel = tabsPanel;
        _closeWhenEmpty = closeWhenEmpty;

        AllControllers.Add(this);
        _tabsScroll.PreviewMouseWheel += OnNoteTabsMouseWheel;
        _tabsScroll.MouseMove += OnTabsScrollMouseMove;
        _tabsScroll.MouseLeftButtonUp += OnTabsScrollMouseLeftButtonUp;
        _tabsScroll.LostMouseCapture += OnTabsScrollLostMouseCapture;
        _window.Closed += (_, _) =>
        {
            CancelDrag();
            AllControllers.Remove(this);
        };
    }

    public int TabCount => _noteTabs.Count;

    public IReadOnlyList<string> TabPaths => _noteTabs.Select(t => t.Path).ToList();

    public string ActiveTabPath => _activeNoteTabPath;

    public string ActiveTabTitle
    {
        get
        {
            var activeNorm = NormalizeTabPath(_activeNoteTabPath);
            if (string.IsNullOrEmpty(activeNorm))
                return "";
            return _noteTabs.FirstOrDefault(t => NormalizeTabPath(t.Path) == activeNorm)?.Title ?? "";
        }
    }

    public string RootDir => _rootDir;

    public event Action? TabsChanged;

    public bool TryHandleWebMessage(string message)
    {
        try
        {
            using var doc = JsonDocument.Parse(message);
            var root = doc.RootElement;
            if (root.ValueKind == JsonValueKind.String)
            {
                var inner = root.GetString();
                if (string.IsNullOrEmpty(inner))
                    return false;
                using var nested = JsonDocument.Parse(inner);
                return HandleRoot(nested.RootElement);
            }

            return HandleRoot(root);
        }
        catch
        {
            return false;
        }
    }

    private bool HandleRoot(JsonElement root)
    {
        if (root.ValueKind != JsonValueKind.Object)
            return false;
        if (!root.TryGetProperty("type", out var typeEl))
            return false;

        var type = typeEl.GetString();
        if (type == "noteTabsChanged")
        {
            var tabs = new List<NoteTabItem>();
            if (root.TryGetProperty("tabs", out var tabsEl) && tabsEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in tabsEl.EnumerateArray())
                {
                    if (item.ValueKind != JsonValueKind.Object)
                        continue;
                    var path = item.TryGetProperty("path", out var pEl) ? pEl.GetString() ?? "" : "";
                    var title = item.TryGetProperty("title", out var tEl) ? tEl.GetString() ?? "" : "";
                    var kind = item.TryGetProperty("kind", out var kEl) ? kEl.GetString() ?? "note" : "note";
                    if (!string.IsNullOrWhiteSpace(path))
                        tabs.Add(new NoteTabItem(path, string.IsNullOrWhiteSpace(title) ? System.IO.Path.GetFileNameWithoutExtension(path) : title, kind));
                }
            }

            var activePath = root.TryGetProperty("activePath", out var activeEl) ? activeEl.GetString() ?? "" : "";
            var rootDir = root.TryGetProperty("rootDir", out var rootEl) ? rootEl.GetString() ?? "" : "";
            _window.Dispatcher.InvokeAsync(() =>
            {
                _noteTabs = tabs;
                _activeNoteTabPath = activePath;
                if (!string.IsNullOrWhiteSpace(rootDir))
                    _rootDir = rootDir;
                PruneSelection();
                RenderNoteTabs();
                TabsChanged?.Invoke();
            });
            return true;
        }

        if (type == "noteTabDetached")
        {
            var transferId = root.TryGetProperty("transferId", out var idEl) ? idEl.GetString() ?? "" : "";
            var remainingCount = root.TryGetProperty("remainingCount", out var rcEl) && rcEl.TryGetInt32(out var rc) ? rc : _noteTabs.Count;
            _window.Dispatcher.InvokeAsync(() => CompleteTransfer(transferId, remainingCount));
            return true;
        }

        return false;
    }

    private static void CompleteTransfer(string transferId, int remainingCount)
    {
        if (string.IsNullOrEmpty(transferId) || !PendingTransfers.Remove(transferId, out var transfer))
            return;

        if (transfer.Paths.Count > 0)
        {
            if (transfer.Target != null)
            {
                transfer.Target.PostWebMessage(new
                {
                    type = "noteTabAttach",
                    path = transfer.Paths[0],
                    paths = transfer.Paths,
                    index = transfer.TargetIndex,
                    activate = true
                });
                if (transfer.Target._window.WindowState == WindowState.Minimized)
                    transfer.Target._window.WindowState = WindowState.Normal;
                transfer.Target._window.Activate();
            }
            else if (!string.IsNullOrWhiteSpace(transfer.Source._rootDir))
            {
                NotepadWindow.OpenNew(transfer.Source._rootDir, transfer.Paths, transfer.TearOffScreenPoint);
            }
        }

        if (transfer.Source._closeWhenEmpty && remainingCount <= 0)
        {
            try { transfer.Source._window.Close(); } catch { }
        }
    }

    private void OnNoteTabsMouseWheel(object sender, MouseWheelEventArgs e)
    {
        _tabsScroll.ScrollToHorizontalOffset(_tabsScroll.HorizontalOffset - e.Delta * 0.5);
        e.Handled = true;
    }

    private void PostNoteTabAction(string type, string? path = null)
    {
        if (path == null)
            PostWebMessage(new { type });
        else
            PostWebMessage(new { type, path });
    }

    public void PostWebMessage(object payload)
    {
        if (_browser.CoreWebView2 == null)
            return;
        var json = JsonSerializer.Serialize(payload, JsonOptions);
        _browser.CoreWebView2.PostWebMessageAsJson(json);
    }

    private static string NormalizeTabPath(string? path)
    {
        return string.IsNullOrWhiteSpace(path) ? "" : path.Trim().TrimEnd('\\', '/').ToLowerInvariant();
    }

    private void PruneSelection()
    {
        if (_selectedTabPaths.Count > 0)
        {
            var valid = new HashSet<string>(_noteTabs.Select(t => NormalizeTabPath(t.Path)), StringComparer.Ordinal);
            _selectedTabPaths.RemoveWhere(p => !valid.Contains(p));
        }
        if (!string.IsNullOrEmpty(_selectionAnchorPath) && !_noteTabs.Any(t => NormalizeTabPath(t.Path) == _selectionAnchorPath))
        {
            _selectionAnchorPath = NormalizeTabPath(_activeNoteTabPath);
        }
    }

    private List<NoteTabItem> GetSelectedTabsInOrder()
    {
        return _noteTabs.Where(t => _selectedTabPaths.Contains(NormalizeTabPath(t.Path))).ToList();
    }

    private void ToggleTabSelection(NoteTabItem tab)
    {
        var clickedNorm = NormalizeTabPath(tab.Path);
        if (string.IsNullOrEmpty(clickedNorm))
            return;

        if (_selectedTabPaths.Count == 0)
        {
            var activeNorm = NormalizeTabPath(_activeNoteTabPath);
            if (!string.IsNullOrEmpty(activeNorm) && _noteTabs.Any(t => NormalizeTabPath(t.Path) == activeNorm))
                _selectedTabPaths.Add(activeNorm);
            _selectedTabPaths.Add(clickedNorm);
            _selectionAnchorPath = clickedNorm;
        }
        else
        {
            if (_selectedTabPaths.Contains(clickedNorm))
                _selectedTabPaths.Remove(clickedNorm);
            else
            {
                _selectedTabPaths.Add(clickedNorm);
                _selectionAnchorPath = clickedNorm;
            }
        }
        RenderNoteTabs();
    }

    private void SelectTabRange(NoteTabItem tab, bool additive)
    {
        var clickedIdx = _noteTabs.FindIndex(t => NormalizeTabPath(t.Path) == NormalizeTabPath(tab.Path));
        if (clickedIdx < 0)
            return;

        var anchorIdx = -1;
        if (!string.IsNullOrEmpty(_selectionAnchorPath))
            anchorIdx = _noteTabs.FindIndex(t => NormalizeTabPath(t.Path) == _selectionAnchorPath);
        if (anchorIdx < 0 && !string.IsNullOrEmpty(_activeNoteTabPath))
            anchorIdx = _noteTabs.FindIndex(t => NormalizeTabPath(t.Path) == NormalizeTabPath(_activeNoteTabPath));
        if (anchorIdx < 0)
            anchorIdx = clickedIdx;

        if (!additive)
            _selectedTabPaths.Clear();

        var start = Math.Min(anchorIdx, clickedIdx);
        var end = Math.Max(anchorIdx, clickedIdx);
        for (var i = start; i <= end; i++)
            _selectedTabPaths.Add(NormalizeTabPath(_noteTabs[i].Path));

        if (string.IsNullOrEmpty(_selectionAnchorPath))
            _selectionAnchorPath = NormalizeTabPath(_noteTabs[anchorIdx].Path);

        RenderNoteTabs();
    }

    private void ClearSelection()
    {
        _selectedTabPaths.Clear();
    }

    public void RenderNoteTabs()
    {
        _tabsPanel.Children.Clear();
        var activeNorm = NormalizeTabPath(_activeNoteTabPath);
        var hasMultiSelection = _selectedTabPaths.Count > 1;
        FrameworkElement? activeElement = null;

        for (var i = 0; i < _noteTabs.Count; i++)
        {
            if (_dropIndicatorIndex == i)
                _tabsPanel.Children.Add(BuildDropIndicator());

            var tab = _noteTabs[i];
            var tabNorm = NormalizeTabPath(tab.Path);
            var isActive = !string.IsNullOrEmpty(activeNorm) && tabNorm == activeNorm;
            var isSelected = _selectedTabPaths.Contains(tabNorm);
            var el = BuildNoteTabElement(tab, isActive, isSelected, hasMultiSelection);
            el.Tag = i;
            _tabsPanel.Children.Add(el);
            if (isActive)
                activeElement = el;
        }

        if (_dropIndicatorIndex == _noteTabs.Count && _dropIndicatorIndex >= 0)
            _tabsPanel.Children.Add(BuildDropIndicator());

        if (!_isDragging && !hasMultiSelection)
            activeElement?.BringIntoView();
    }

    private FrameworkElement BuildDropIndicator()
    {
        var accent = _window.TryFindResource("TitleBarAccentBrush") as Brush
            ?? new SolidColorBrush(Color.FromRgb(226, 61, 61));
        return new Border
        {
            Width = 2,
            Height = 20,
            Margin = new Thickness(0, 0, 0, 5),
            VerticalAlignment = VerticalAlignment.Bottom,
            CornerRadius = new CornerRadius(1),
            Background = accent,
            IsHitTestVisible = false
        };
    }

    private FrameworkElement BuildNoteTabElement(NoteTabItem tab, bool isActive, bool isSelected, bool hasMultiSelection)
    {
        var accentBrush = _window.TryFindResource("TitleBarAccentBrush") as Brush
            ?? new SolidColorBrush(Color.FromRgb(226, 61, 61));
        var showSelectedRing = isSelected && (hasMultiSelection || !isActive);

        var border = new Border
        {
            Height = isActive ? ActiveTabHeight : 25,
            MaxWidth = tab.Kind == "linked-note" ? 240 : 190,
            MinWidth = 72,
            Padding = isActive ? new Thickness(11, 0, 5, 4) : new Thickness(10, 0, 5, 0),
            CornerRadius = isActive ? new CornerRadius(0) : new CornerRadius(6),
            BorderThickness = isActive
                ? new Thickness(0)
                : (showSelectedRing ? new Thickness(1) : new Thickness(0)),
            Cursor = Cursors.Hand,
            ToolTip = tab.Title,
            SnapsToDevicePixels = true
        };
        WindowChrome.SetIsHitTestVisibleInChrome(border, true);

        void ApplyState(bool hovered)
        {
            if (isActive)
            {
                border.Background = Brushes.Transparent;
                border.BorderBrush = Brushes.Transparent;
            }
            else if (showSelectedRing)
            {
                border.Background = hovered
                    ? (Brush)_window.Resources["TitleBarPressedBrush"]
                    : (Brush)_window.Resources["TitleBarHoverBrush"];
                border.BorderBrush = accentBrush;
            }
            else
            {
                border.Background = hovered ? (Brush)_window.Resources["TitleBarHoverBrush"] : Brushes.Transparent;
                border.BorderBrush = Brushes.Transparent;
            }
        }

        ApplyState(false);

        var grid = new Grid();
        var colIndex = 0;
        var isListTab = tab.Kind.StartsWith("list-", StringComparison.Ordinal);
        Geometry? tabIcon = tab.Kind switch
        {
            "album" => AlbumIconGeometry,
            "linked-note" => LinkedNoteIconGeometry,
            "list-image" => BrowseListIconGeometry,
            "list-audio" => AudioListIconGeometry,
            "list-video" => VideoListIconGeometry,
            _ => null
        };
        if (tabIcon != null)
        {
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            var iconPath = new System.Windows.Shapes.Path
            {
                Data = tabIcon,
                Stroke = (isActive || showSelectedRing) ? (Brush)_window.Resources["TitleBarFgBrush"] : (Brush)_window.Resources["TitleBarMutedFgBrush"],
                StrokeThickness = 1.15,
                Width = 13,
                Height = 12,
                Stretch = Stretch.Uniform,
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 0, 5, 0)
            };
            Grid.SetColumn(iconPath, colIndex++);
            grid.Children.Add(iconPath);
        }

        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var label = new TextBlock
        {
            Text = tab.Title,
            FontSize = 12,
            FontWeight = isActive ? FontWeights.Bold : (showSelectedRing ? FontWeights.SemiBold : FontWeights.Normal),
            Foreground = (isActive || showSelectedRing) ? (Brush)_window.Resources["TitleBarFgBrush"] : (Brush)_window.Resources["TitleBarMutedFgBrush"],
            VerticalAlignment = VerticalAlignment.Center,
            TextTrimming = TextTrimming.CharacterEllipsis,
            Margin = new Thickness(0, 0, 4, 0)
        };
        Grid.SetColumn(label, colIndex++);
        grid.Children.Add(label);

        var closeBtn = new Button
        {
            Style = (Style)_window.Resources["TitleBarTabCloseButtonStyle"],
            Content = "×",
            ToolTip = Localizer.T("titlebar.closeTab"),
            VerticalAlignment = VerticalAlignment.Center
        };
        closeBtn.Click += (_, e) =>
        {
            e.Handled = true;
            _selectedTabPaths.Remove(NormalizeTabPath(tab.Path));
            PostNoteTabAction("noteTabClose", tab.Path);
        };
        Grid.SetColumn(closeBtn, colIndex);
        grid.Children.Add(closeBtn);

        border.Child = grid;

        border.MouseEnter += (_, _) => ApplyState(true);
        border.MouseLeave += (_, _) => ApplyState(false);
        border.MouseLeftButtonDown += (_, e) =>
        {
            if (e.OriginalSource is DependencyObject dep && IsDescendantOf(dep, closeBtn))
                return;
            e.Handled = true;
            var mods = Keyboard.Modifiers;
            if ((mods & ModifierKeys.Shift) != 0)
            {
                SelectTabRange(tab, additive: (mods & ModifierKeys.Control) != 0);
                return;
            }
            if ((mods & ModifierKeys.Control) != 0)
            {
                ToggleTabSelection(tab);
                return;
            }
            BeginPotentialDrag(tab);
        };
        border.MouseDown += (_, e) =>
        {
            if (e.ChangedButton == MouseButton.Middle)
            {
                e.Handled = true;
                _selectedTabPaths.Remove(NormalizeTabPath(tab.Path));
                PostNoteTabAction("noteTabClose", tab.Path);
            }
        };

        var menu = NativeContextMenu.CreateEmpty();
        menu.Opened += (_, _) =>
        {
            var tabNorm = NormalizeTabPath(tab.Path);
            var useBatch = _selectedTabPaths.Count > 1 && _selectedTabPaths.Contains(tabNorm);
            var targetTabs = useBatch ? GetSelectedTabsInOrder() : new List<NoteTabItem> { tab };
            var movableTabs = targetTabs.Where(t => !t.Kind.StartsWith("list-", StringComparison.Ordinal)).ToList();

            var specs = new List<NativeMenuItemSpec>();
            var actions = new Dictionary<string, Action>(StringComparer.Ordinal);

            if (targetTabs.Count > 1)
            {
                specs.Add(NativeMenuItemSpec.Action(
                    "moveBatch",
                    Localizer.T("titlebar.moveSelectedToNewWindow").Replace("{n}", movableTabs.Count.ToString()),
                    enabled: movableTabs.Count > 0 && !string.IsNullOrWhiteSpace(_rootDir)));
                actions["moveBatch"] = () =>
                {
                    if (movableTabs.Count > 0 && !string.IsNullOrWhiteSpace(_rootDir))
                    {
                        ClearSelection();
                        StartCrossWindowTransfer(null, movableTabs, -1, null);
                    }
                };

                specs.Add(NativeMenuItemSpec.Action(
                    "closeBatch",
                    Localizer.T("titlebar.closeSelectedTabs").Replace("{n}", targetTabs.Count.ToString())));
                actions["closeBatch"] = () =>
                {
                    ClearSelection();
                    PostWebMessage(new
                    {
                        type = "noteTabCloseBatch",
                        paths = targetTabs.Select(t => t.Path).ToList()
                    });
                };

                specs.Add(NativeMenuItemSpec.Action(
                    "closeOthersBatch",
                    Localizer.T("titlebar.closeOtherTabs"),
                    enabled: _noteTabs.Count > targetTabs.Count));
                actions["closeOthersBatch"] = () =>
                {
                    ClearSelection();
                    PostWebMessage(new
                    {
                        type = "noteTabCloseOthers",
                        paths = targetTabs.Select(t => t.Path).ToList()
                    });
                };
            }
            else
            {
                specs.Add(NativeMenuItemSpec.Action(
                    "moveSingle",
                    Localizer.T("titlebar.moveToNewWindow"),
                    enabled: !isListTab && !string.IsNullOrWhiteSpace(_rootDir)));
                actions["moveSingle"] = () =>
                {
                    if (!isListTab && !string.IsNullOrWhiteSpace(_rootDir))
                    {
                        ClearSelection();
                        StartCrossWindowTransfer(null, new List<NoteTabItem> { tab }, -1, null);
                    }
                };

                if (!isListTab && !string.IsNullOrWhiteSpace(tab.Path))
                {
                    specs.Add(NativeMenuItemSpec.Action(
                        "revealInTree",
                        Localizer.T("titlebar.revealInTree")));
                    actions["revealInTree"] = () =>
                    {
                        PostNoteTabAction("noteTabReveal", tab.Path);
                    };

                    specs.Add(NativeMenuItemSpec.Action(
                        "copyPath",
                        Localizer.T("notepad.menuCopyPath")));
                    actions["copyPath"] = () =>
                    {
                        try { Clipboard.SetText(NotepadStore.ResolveCopyPath(tab.Path)); } catch { }
                    };
                }

                specs.Add(NativeMenuItemSpec.Action(
                    "closeOthers",
                    Localizer.T("titlebar.closeOtherTabs"),
                    enabled: _noteTabs.Count > 1));
                actions["closeOthers"] = () =>
                {
                    ClearSelection();
                    PostNoteTabAction("noteTabCloseOthers", tab.Path);
                };
            }

            specs.Add(NativeMenuItemSpec.Separator());
            specs.Add(NativeMenuItemSpec.Action(
                "closeAll",
                Localizer.T("titlebar.closeAllTabs"),
                enabled: _noteTabs.Count > 0));
            actions["closeAll"] = () =>
            {
                ClearSelection();
                PostNoteTabAction("noteTabCloseAll");
            };

            NativeContextMenu.Populate(menu, specs, id =>
            {
                if (actions.TryGetValue(id, out var act))
                    act();
            });
        };

        border.ContextMenu = menu;

        if (!isActive)
        {
            border.Margin = new Thickness(2, 0, 2, 3);
            Panel.SetZIndex(border, 1);
            return border;
        }

        var activeBg = (Brush)_window.Resources["TitleBarTabActiveBgBrush"];
        var activeBorder = showSelectedRing ? accentBrush : (Brush)_window.Resources["TitleBarTabActiveBorderBrush"];

        var container = new Grid
        {
            Height = ActiveTabHeight,
            Margin = new Thickness(-2, 4, -2, 0),
            VerticalAlignment = VerticalAlignment.Bottom
        };
        Panel.SetZIndex(container, 2);

        var fillPath = new System.Windows.Shapes.Path
        {
            Fill = activeBg,
            IsHitTestVisible = false
        };
        var strokePath = new System.Windows.Shapes.Path
        {
            Stroke = activeBorder,
            StrokeThickness = showSelectedRing ? 1.5 : 1,
            StrokeStartLineCap = PenLineCap.Flat,
            StrokeEndLineCap = PenLineCap.Flat,
            IsHitTestVisible = false
        };

        border.Margin = new Thickness(ActiveTabRadius, 0, ActiveTabRadius, 0);

        container.SizeChanged += (_, e) =>
        {
            UpdateActiveTabGeometry(fillPath, strokePath, e.NewSize.Width, e.NewSize.Height);
        };

        container.Children.Add(fillPath);
        container.Children.Add(strokePath);
        container.Children.Add(border);
        return container;
    }

    private static void UpdateActiveTabGeometry(
        System.Windows.Shapes.Path fillPath,
        System.Windows.Shapes.Path strokePath,
        double width,
        double height)
    {
        if (width < ActiveTabRadius * 4 || height < ActiveTabRadius * 2)
            return;

        const double r = ActiveTabRadius - 0.5; // 6.5px arc radius centered on 0.5px stroke grid
        const double xLeft = ActiveTabRadius + 0.5; // 7.5px
        var xRight = width - ActiveTabRadius - 0.5;
        var yBottomStroke = height - 0.5;
        const double yTop = 0.5;
        const double yTopArcEnd = ActiveTabRadius; // 7.0px
        var yBottomArcStart = height - ActiveTabRadius; // 21.0px
        const double xInnerLeft = xLeft + r; // 14.0px
        var xInnerRight = xRight - r;
        const double xOuterLeft = xLeft - r; // 1.0px
        var xOuterRight = xRight + r;

        var arcSize = new Size(r, r);

        var fillGeo = new StreamGeometry();
        using (var ctx = fillGeo.Open())
        {
            ctx.BeginFigure(new Point(0, height), isFilled: true, isClosed: true);
            ctx.LineTo(new Point(xOuterLeft, height), isStroked: false, isSmoothJoin: false);
            ctx.ArcTo(new Point(xLeft, yBottomArcStart), arcSize, 0, false, SweepDirection.Counterclockwise, false, false);
            ctx.LineTo(new Point(xLeft, yTopArcEnd), isStroked: false, isSmoothJoin: false);
            ctx.ArcTo(new Point(xInnerLeft, yTop), arcSize, 0, false, SweepDirection.Clockwise, false, false);
            ctx.LineTo(new Point(xInnerRight, yTop), isStroked: false, isSmoothJoin: false);
            ctx.ArcTo(new Point(xRight, yTopArcEnd), arcSize, 0, false, SweepDirection.Clockwise, false, false);
            ctx.LineTo(new Point(xRight, yBottomArcStart), isStroked: false, isSmoothJoin: false);
            ctx.ArcTo(new Point(xOuterRight, height), arcSize, 0, false, SweepDirection.Counterclockwise, false, false);
            ctx.LineTo(new Point(width, height), isStroked: false, isSmoothJoin: false);
        }
        fillGeo.Freeze();
        fillPath.Data = fillGeo;

        var strokeGeo = new StreamGeometry();
        using (var ctx = strokeGeo.Open())
        {
            ctx.BeginFigure(new Point(0, yBottomStroke), isFilled: false, isClosed: false);
            ctx.LineTo(new Point(xOuterLeft, yBottomStroke), isStroked: true, isSmoothJoin: true);
            ctx.ArcTo(new Point(xLeft, yBottomArcStart), arcSize, 0, false, SweepDirection.Counterclockwise, true, true);
            ctx.LineTo(new Point(xLeft, yTopArcEnd), isStroked: true, isSmoothJoin: true);
            ctx.ArcTo(new Point(xInnerLeft, yTop), arcSize, 0, false, SweepDirection.Clockwise, true, true);
            ctx.LineTo(new Point(xInnerRight, yTop), isStroked: true, isSmoothJoin: true);
            ctx.ArcTo(new Point(xRight, yTopArcEnd), arcSize, 0, false, SweepDirection.Clockwise, true, true);
            ctx.LineTo(new Point(xRight, yBottomArcStart), isStroked: true, isSmoothJoin: true);
            ctx.ArcTo(new Point(xOuterRight, yBottomStroke), arcSize, 0, false, SweepDirection.Counterclockwise, true, true);
            ctx.LineTo(new Point(width, yBottomStroke), isStroked: true, isSmoothJoin: true);
        }
        strokeGeo.Freeze();
        strokePath.Data = strokeGeo;
    }

    private void BeginPotentialDrag(NoteTabItem tab)
    {
        CancelDrag();
        _pendingDragTab = tab;
        var tabNorm = NormalizeTabPath(tab.Path);
        _draggingTabs = _selectedTabPaths.Count > 1 && _selectedTabPaths.Contains(tabNorm)
            ? GetSelectedTabsInOrder()
            : new List<NoteTabItem> { tab };
        GetCursorPos(out _dragStartScreen);
        _isDragging = false;
        _tabsScroll.CaptureMouse();
    }

    private void OnTabsScrollMouseMove(object sender, MouseEventArgs e)
    {
        if (_pendingDragTab == null)
            return;

        if (e.LeftButton != MouseButtonState.Pressed)
        {
            FinishOrCancelDrag(commit: false);
            return;
        }

        GetCursorPos(out var cur);
        if (!_isDragging)
        {
            if (Math.Abs(cur.X - _dragStartScreen.X) < 6 && Math.Abs(cur.Y - _dragStartScreen.Y) < 6)
                return;
            _isDragging = true;
            ShowDragGhost(_pendingDragTab, _draggingTabs.Count, cur);
        }

        MoveDragGhost(cur);
        UpdateDropTarget(cur);
    }

    private void OnTabsScrollMouseLeftButtonUp(object sender, MouseButtonEventArgs e)
    {
        if (_pendingDragTab == null)
            return;
        e.Handled = true;
        FinishOrCancelDrag(commit: true);
    }

    private void OnTabsScrollLostMouseCapture(object sender, MouseEventArgs e)
    {
        if (_pendingDragTab != null)
            CancelDrag();
    }

    private void FinishOrCancelDrag(bool commit)
    {
        var tab = _pendingDragTab;
        var dragTabs = _draggingTabs.ToList();
        var wasDragging = _isDragging;
        var dropTarget = _currentDropTarget;
        var dropIndex = _currentDropIndex;

        GetCursorPos(out var dropCursor);
        CancelDrag();

        if (tab == null || !commit)
            return;

        if (!wasDragging)
        {
            var hadSelection = _selectedTabPaths.Count > 0;
            ClearSelection();
            _selectionAnchorPath = NormalizeTabPath(tab.Path);
            if (hadSelection)
                RenderNoteTabs();
            PostNoteTabAction("noteTabSelect", tab.Path);
            return;
        }

        if (dropTarget == this && dropIndex >= 0)
        {
            if (dragTabs.Count <= 1)
            {
                var oldIndex = _noteTabs.FindIndex(t => NormalizeTabPath(t.Path) == NormalizeTabPath(tab.Path));
                if (oldIndex < 0)
                    return;
                var newIndex = dropIndex > oldIndex ? dropIndex - 1 : dropIndex;
                newIndex = Math.Max(0, Math.Min(_noteTabs.Count - 1, newIndex));
                if (newIndex != oldIndex)
                {
                    var moved = _noteTabs[oldIndex];
                    _noteTabs.RemoveAt(oldIndex);
                    _noteTabs.Insert(newIndex, moved);
                    RenderNoteTabs();
                    PostWebMessage(new
                    {
                        type = "noteTabReorder",
                        paths = _noteTabs.Select(t => t.Path).ToList()
                    });
                }
            }
            else
            {
                var dragNorms = new HashSet<string>(dragTabs.Select(t => NormalizeTabPath(t.Path)), StringComparer.Ordinal);
                var beforeCount = 0;
                for (var i = 0; i < Math.Min(dropIndex, _noteTabs.Count); i++)
                {
                    if (!dragNorms.Contains(NormalizeTabPath(_noteTabs[i].Path)))
                        beforeCount++;
                }
                var remaining = _noteTabs.Where(t => !dragNorms.Contains(NormalizeTabPath(t.Path))).ToList();
                var insertAt = Math.Max(0, Math.Min(remaining.Count, beforeCount));
                var nextOrder = new List<NoteTabItem>(_noteTabs.Count);
                nextOrder.AddRange(remaining.Take(insertAt));
                nextOrder.AddRange(dragTabs);
                nextOrder.AddRange(remaining.Skip(insertAt));
                if (!nextOrder.Select(t => NormalizeTabPath(t.Path)).SequenceEqual(_noteTabs.Select(t => NormalizeTabPath(t.Path))))
                {
                    _noteTabs = nextOrder;
                    RenderNoteTabs();
                    PostWebMessage(new
                    {
                        type = "noteTabReorder",
                        paths = _noteTabs.Select(t => t.Path).ToList()
                    });
                }
            }
            return;
        }

        var movableTabs = dragTabs.Where(t => !t.Kind.StartsWith("list-", StringComparison.Ordinal)).ToList();
        if (dropTarget != null && dropTarget != this)
        {
            if (movableTabs.Count > 0)
            {
                ClearSelection();
                StartCrossWindowTransfer(dropTarget, movableTabs, Math.Max(0, dropIndex), null);
            }
            return;
        }

        // Dropped outside any tab bar: tear off into a new window if far enough from own titlebar
        if (movableTabs.Count > 0 && !IsPointNearOwnTitleBar(dropCursor) && (!_closeWhenEmpty || _noteTabs.Count > movableTabs.Count) && !string.IsNullOrWhiteSpace(_rootDir))
        {
            var dpi = VisualTreeHelper.GetDpi(_window);
            var dipPt = new Point(
                dropCursor.X / (dpi.DpiScaleX > 0 ? dpi.DpiScaleX : 1.0),
                dropCursor.Y / (dpi.DpiScaleY > 0 ? dpi.DpiScaleY : 1.0));
            ClearSelection();
            StartCrossWindowTransfer(null, movableTabs, 0, dipPt);
        }
    }

    private void StartCrossWindowTransfer(NoteTabBarController? target, List<NoteTabItem> tabs, int targetIndex, Point? tearOffPoint)
    {
        if (tabs.Count == 0)
            return;
        var paths = tabs.Select(t => t.Path).ToList();
        var transferId = Guid.NewGuid().ToString("N")[..10];
        PendingTransfers[transferId] = new PendingTransfer(this, target, paths, targetIndex, tearOffPoint);
        PostWebMessage(new
        {
            type = "noteTabDetach",
            path = paths[0],
            paths,
            transferId
        });
    }

    private void CancelDrag()
    {
        _pendingDragTab = null;
        _draggingTabs.Clear();
        _isDragging = false;
        if (_currentDropTarget != null)
        {
            _currentDropTarget.SetDropIndicator(-1);
            _currentDropTarget = null;
        }
        _currentDropIndex = -1;
        if (_tabsScroll.IsMouseCaptured)
            _tabsScroll.ReleaseMouseCapture();
        CloseDragGhost();
    }

    private void SetDropIndicator(int index)
    {
        if (_dropIndicatorIndex == index)
            return;
        _dropIndicatorIndex = index;
        RenderNoteTabs();
    }

    private void UpdateDropTarget(POINT screenPt)
    {
        var hit = FindDropTargetController(screenPt);
        if (hit == null)
        {
            if (_currentDropTarget != null)
            {
                _currentDropTarget.SetDropIndicator(-1);
                _currentDropTarget = null;
            }
            _currentDropIndex = -1;
            return;
        }

        var idx = hit.ComputeDropIndex(screenPt);
        if (_currentDropTarget != null && _currentDropTarget != hit)
            _currentDropTarget.SetDropIndicator(-1);

        _currentDropTarget = hit;
        _currentDropIndex = idx;
        hit.SetDropIndicator(idx);
    }

    private static NoteTabBarController? FindDropTargetController(POINT screenPt)
    {
        // Prefer the frontmost window under cursor via WindowFromPoint
        var hwndUnder = WindowFromPoint(screenPt);
        var rootUnder = hwndUnder != IntPtr.Zero ? GetAncestor(hwndUnder, GA_ROOT) : IntPtr.Zero;

        if (rootUnder != IntPtr.Zero)
        {
            foreach (var ctrl in AllControllers)
            {
                if (!ctrl._window.IsVisible || ctrl._window.WindowState == WindowState.Minimized)
                    continue;
                var ctrlHwnd = new WindowInteropHelper(ctrl._window).Handle;
                if (ctrlHwnd == rootUnder && ctrl.IsPointInTabBarDropZone(screenPt))
                    return ctrl;
            }
        }

        // Fallback: check if cursor is slightly above/around any visible window's tab bar
        foreach (var ctrl in AllControllers)
        {
            if (!ctrl._window.IsVisible || ctrl._window.WindowState == WindowState.Minimized)
                continue;
            if (ctrl.IsPointInTabBarDropZone(screenPt))
                return ctrl;
        }

        return null;
    }

    private bool IsPointInTabBarDropZone(POINT screenPt)
    {
        try
        {
            var topLeft = _titleBarBorder.PointToScreen(new Point(0, 0));
            var bottomRight = _titleBarBorder.PointToScreen(new Point(_titleBarBorder.ActualWidth, _titleBarBorder.ActualHeight));
            var dpi = VisualTreeHelper.GetDpi(_window);
            var padTop = 16 * (dpi.DpiScaleY > 0 ? dpi.DpiScaleY : 1.0);
            var padBottom = 28 * (dpi.DpiScaleY > 0 ? dpi.DpiScaleY : 1.0);
            return screenPt.X >= topLeft.X - 8
                && screenPt.X <= bottomRight.X + 8
                && screenPt.Y >= topLeft.Y - padTop
                && screenPt.Y <= bottomRight.Y + padBottom;
        }
        catch
        {
            return false;
        }
    }

    private bool IsPointNearOwnTitleBar(POINT screenPt)
    {
        try
        {
            var topLeft = _titleBarBorder.PointToScreen(new Point(0, 0));
            var bottomRight = _titleBarBorder.PointToScreen(new Point(_titleBarBorder.ActualWidth, _titleBarBorder.ActualHeight));
            var dpi = VisualTreeHelper.GetDpi(_window);
            var pad = 56 * (dpi.DpiScaleY > 0 ? dpi.DpiScaleY : 1.0);
            return screenPt.X >= topLeft.X - pad
                && screenPt.X <= bottomRight.X + pad
                && screenPt.Y >= topLeft.Y - pad
                && screenPt.Y <= bottomRight.Y + pad;
        }
        catch
        {
            return true;
        }
    }

    private int ComputeDropIndex(POINT screenPt)
    {
        var idx = 0;
        foreach (UIElement child in _tabsPanel.Children)
        {
            if (child is not FrameworkElement fe || fe.Tag is not int tabIndex)
                continue;
            try
            {
                var left = fe.PointToScreen(new Point(0, 0)).X;
                var right = fe.PointToScreen(new Point(fe.ActualWidth, 0)).X;
                var mid = (left + right) / 2.0;
                if (screenPt.X < mid)
                    return tabIndex;
                idx = tabIndex + 1;
            }
            catch
            {
                idx = tabIndex + 1;
            }
        }
        return idx;
    }

    private void ShowDragGhost(NoteTabItem tab, int count, POINT screenPt)
    {
        CloseDragGhost();
        var bg = _window.Resources["TitleBarTabActiveBgBrush"] as Brush ?? Brushes.White;
        var borderBrush = _window.Resources["TitleBarTabActiveBorderBrush"] as Brush ?? Brushes.Gray;
        var fg = _window.Resources["TitleBarFgBrush"] as Brush ?? Brushes.Black;
        var ghostText = count > 1 ? $"{tab.Title} (+{count - 1})" : tab.Title;

        var pill = new Border
        {
            Background = bg,
            BorderBrush = borderBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(7),
            Padding = new Thickness(12, 5, 12, 5),
            Opacity = 0.92,
            Child = new TextBlock
            {
                Text = ghostText,
                FontSize = 12,
                FontWeight = FontWeights.SemiBold,
                Foreground = fg,
                MaxWidth = 220,
                TextTrimming = TextTrimming.CharacterEllipsis
            }
        };

        var ghost = new Window
        {
            WindowStyle = WindowStyle.None,
            AllowsTransparency = true,
            Background = Brushes.Transparent,
            ShowInTaskbar = false,
            ShowActivated = false,
            Topmost = true,
            SizeToContent = SizeToContent.WidthAndHeight,
            IsHitTestVisible = false,
            Focusable = false,
            Content = pill
        };
        ghost.SourceInitialized += (_, _) =>
        {
            var hwnd = new WindowInteropHelper(ghost).Handle;
            var exStyle = GetWindowLong(hwnd, GWL_EXSTYLE);
            SetWindowLong(hwnd, GWL_EXSTYLE, exStyle | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE);
        };
        _dragGhost = ghost;
        MoveDragGhost(screenPt);
        ghost.Show();
    }

    private void MoveDragGhost(POINT screenPt)
    {
        if (_dragGhost == null)
            return;
        var dpi = VisualTreeHelper.GetDpi(_window);
        var sx = dpi.DpiScaleX > 0 ? dpi.DpiScaleX : 1.0;
        var sy = dpi.DpiScaleY > 0 ? dpi.DpiScaleY : 1.0;
        _dragGhost.Left = screenPt.X / sx + 12;
        _dragGhost.Top = screenPt.Y / sy + 10;
    }

    private void CloseDragGhost()
    {
        if (_dragGhost == null)
            return;
        try { _dragGhost.Close(); } catch { }
        _dragGhost = null;
    }

    private static bool IsDescendantOf(DependencyObject node, DependencyObject ancestor)
    {
        var current = node;
        while (current != null)
        {
            if (ReferenceEquals(current, ancestor))
                return true;
            current = VisualTreeHelper.GetParent(current);
        }
        return false;
    }
}
