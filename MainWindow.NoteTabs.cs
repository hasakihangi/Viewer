using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Shell;
using Viwer.Host;

namespace Viwer;

public partial class MainWindow
{
    private sealed record NoteTabItem(string Path, string Title);

    private List<NoteTabItem> _noteTabs = new();
    private string _activeNoteTabPath = "";

    private void OnNoteTabsMouseWheel(object sender, MouseWheelEventArgs e)
    {
        if (NoteTabsScroll == null)
            return;
        NoteTabsScroll.ScrollToHorizontalOffset(NoteTabsScroll.HorizontalOffset - e.Delta * 0.5);
        e.Handled = true;
    }

    private bool TryHandleNoteTabsMessage(string message)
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
                return ParseNoteTabsRoot(nested.RootElement);
            }

            return ParseNoteTabsRoot(root);
        }
        catch
        {
            return false;
        }
    }

    private bool ParseNoteTabsRoot(JsonElement root)
    {
        if (root.ValueKind != JsonValueKind.Object)
            return false;
        if (!root.TryGetProperty("type", out var typeEl) || typeEl.GetString() != "noteTabsChanged")
            return false;

        var tabs = new List<NoteTabItem>();
        if (root.TryGetProperty("tabs", out var tabsEl) && tabsEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in tabsEl.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object)
                    continue;
                var path = item.TryGetProperty("path", out var pEl) ? pEl.GetString() ?? "" : "";
                var title = item.TryGetProperty("title", out var tEl) ? tEl.GetString() ?? "" : "";
                if (!string.IsNullOrWhiteSpace(path))
                    tabs.Add(new NoteTabItem(path, string.IsNullOrWhiteSpace(title) ? Path.GetFileNameWithoutExtension(path) : title));
            }
        }

        var activePath = root.TryGetProperty("activePath", out var activeEl) ? activeEl.GetString() ?? "" : "";
        Dispatcher.InvokeAsync(() =>
        {
            _noteTabs = tabs;
            _activeNoteTabPath = activePath;
            RenderNoteTabs();
        });
        return true;
    }

    private void PostNoteTabAction(string type, string? path = null)
    {
        if (Browser.CoreWebView2 == null)
            return;
        var json = path == null
            ? JsonSerializer.Serialize(new { type }, JsonOptions)
            : JsonSerializer.Serialize(new { type, path }, JsonOptions);
        Browser.CoreWebView2.PostWebMessageAsJson(json);
    }

    private static string NormalizeTabPath(string? path)
    {
        return string.IsNullOrWhiteSpace(path) ? "" : path.Trim().TrimEnd('\\', '/').ToLowerInvariant();
    }

    private void RenderNoteTabs()
    {
        if (NoteTabsPanel == null)
            return;

        NoteTabsPanel.Children.Clear();
        var activeNorm = NormalizeTabPath(_activeNoteTabPath);
        FrameworkElement? activeElement = null;

        foreach (var tab in _noteTabs)
        {
            var isActive = !string.IsNullOrEmpty(activeNorm) && NormalizeTabPath(tab.Path) == activeNorm;
            var el = BuildNoteTabElement(tab, isActive);
            NoteTabsPanel.Children.Add(el);
            if (isActive)
                activeElement = el;
        }

        activeElement?.BringIntoView();
    }

    private static readonly Geometry TabLeftWingFillGeometry = Geometry.Parse("M 0,7 L 7,7 L 7,0 A 7,7 0 0 1 0,7 Z");
    private static readonly Geometry TabLeftWingStrokeGeometry = Geometry.Parse("M 6.5,0 A 6.5,6.5 0 0 1 0,6.5");
    private static readonly Geometry TabRightWingFillGeometry = Geometry.Parse("M 0,0 A 7,7 0 0 0 7,7 L 0,7 Z");
    private static readonly Geometry TabRightWingStrokeGeometry = Geometry.Parse("M 0.5,0 A 6.5,6.5 0 0 0 7,6.5");

    private FrameworkElement BuildNoteTabElement(NoteTabItem tab, bool isActive)
    {
        var border = new Border
        {
            Height = isActive ? 28 : 25,
            MaxWidth = 190,
            MinWidth = 72,
            Padding = isActive ? new Thickness(10, 0, 5, 4) : new Thickness(10, 0, 5, 0),
            CornerRadius = isActive ? new CornerRadius(7, 7, 0, 0) : new CornerRadius(6),
            BorderThickness = isActive ? new Thickness(1, 1, 1, 0) : new Thickness(0),
            Cursor = Cursors.Hand,
            ToolTip = tab.Title,
            SnapsToDevicePixels = true
        };
        WindowChrome.SetIsHitTestVisibleInChrome(border, true);

        void ApplyState(bool hovered)
        {
            if (isActive)
            {
                border.Background = (Brush)Resources["TitleBarTabActiveBgBrush"];
                border.BorderBrush = (Brush)Resources["TitleBarTabActiveBorderBrush"];
            }
            else
            {
                border.Background = hovered ? (Brush)Resources["TitleBarHoverBrush"] : Brushes.Transparent;
                border.BorderBrush = Brushes.Transparent;
            }
        }

        ApplyState(false);

        var grid = new Grid();
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var label = new TextBlock
        {
            Text = tab.Title,
            FontSize = 12,
            FontWeight = isActive ? FontWeights.Bold : FontWeights.Normal,
            Foreground = isActive ? (Brush)Resources["TitleBarFgBrush"] : (Brush)Resources["TitleBarMutedFgBrush"],
            VerticalAlignment = VerticalAlignment.Center,
            TextTrimming = TextTrimming.CharacterEllipsis,
            Margin = new Thickness(0, 0, 4, 0)
        };
        Grid.SetColumn(label, 0);
        grid.Children.Add(label);

        var closeBtn = new Button
        {
            Style = (Style)Resources["TitleBarTabCloseButtonStyle"],
            Content = "×",
            ToolTip = Localizer.T("titlebar.closeTab"),
            VerticalAlignment = VerticalAlignment.Center
        };
        closeBtn.Click += (_, e) =>
        {
            e.Handled = true;
            PostNoteTabAction("noteTabClose", tab.Path);
        };
        Grid.SetColumn(closeBtn, 1);
        grid.Children.Add(closeBtn);

        border.Child = grid;

        border.MouseEnter += (_, _) => ApplyState(true);
        border.MouseLeave += (_, _) => ApplyState(false);
        border.MouseLeftButtonDown += (_, e) =>
        {
            if (e.OriginalSource is DependencyObject dep && IsDescendantOf(dep, closeBtn))
                return;
            e.Handled = true;
            PostNoteTabAction("noteTabSelect", tab.Path);
        };
        border.MouseDown += (_, e) =>
        {
            if (e.ChangedButton == MouseButton.Middle)
            {
                e.Handled = true;
                PostNoteTabAction("noteTabClose", tab.Path);
            }
        };

        var menu = new ContextMenu();
        var closeOthersItem = new MenuItem
        {
            Header = Localizer.T("titlebar.closeOtherTabs"),
            IsEnabled = _noteTabs.Count > 1
        };
        closeOthersItem.Click += (_, _) => PostNoteTabAction("noteTabCloseOthers", tab.Path);
        menu.Items.Add(closeOthersItem);

        var closeAllItem = new MenuItem
        {
            Header = Localizer.T("titlebar.closeAllTabs"),
            IsEnabled = _noteTabs.Count > 0
        };
        closeAllItem.Click += (_, _) => PostNoteTabAction("noteTabCloseAll");
        menu.Items.Add(closeAllItem);

        border.ContextMenu = menu;

        if (!isActive)
        {
            border.Margin = new Thickness(2, 0, 2, 3);
            Panel.SetZIndex(border, 1);
            return border;
        }

        var activeBg = (Brush)Resources["TitleBarTabActiveBgBrush"];
        var activeBorder = (Brush)Resources["TitleBarTabActiveBorderBrush"];

        var container = new Grid
        {
            Margin = new Thickness(-2, 4, -2, 0),
            VerticalAlignment = VerticalAlignment.Bottom
        };
        container.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(7) });
        container.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        container.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(7) });
        Panel.SetZIndex(container, 2);

        var leftWing = new Grid
        {
            Width = 7,
            Height = 7,
            VerticalAlignment = VerticalAlignment.Bottom,
            Margin = new Thickness(0, 0, -1, 0),
            IsHitTestVisible = false
        };
        leftWing.Children.Add(new System.Windows.Shapes.Path { Data = TabLeftWingFillGeometry, Fill = activeBg });
        leftWing.Children.Add(new System.Windows.Shapes.Path { Data = TabLeftWingStrokeGeometry, Stroke = activeBorder, StrokeThickness = 1 });
        Grid.SetColumn(leftWing, 0);

        Grid.SetColumn(border, 1);

        var rightWing = new Grid
        {
            Width = 7,
            Height = 7,
            VerticalAlignment = VerticalAlignment.Bottom,
            Margin = new Thickness(-1, 0, 0, 0),
            IsHitTestVisible = false
        };
        rightWing.Children.Add(new System.Windows.Shapes.Path { Data = TabRightWingFillGeometry, Fill = activeBg });
        rightWing.Children.Add(new System.Windows.Shapes.Path { Data = TabRightWingStrokeGeometry, Stroke = activeBorder, StrokeThickness = 1 });
        Grid.SetColumn(rightWing, 2);

        container.Children.Add(leftWing);
        container.Children.Add(border);
        container.Children.Add(rightWing);
        return container;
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
