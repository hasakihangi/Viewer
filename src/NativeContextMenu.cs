using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Media;
using System.Windows.Media.Effects;
using System.Windows.Shapes;
using Microsoft.Web.WebView2.Wpf;
using Viewer.Host;

namespace Viewer;

internal sealed class NativeMenuItemSpec
{
    public string Id { get; set; } = "";
    public string Label { get; set; } = "";
    public string Kind { get; set; } = "action"; // "action" | "separator" | "submenu"
    public bool Enabled { get; set; } = true;
    public bool Checked { get; set; }
    public bool Danger { get; set; }
    public string? DotColor { get; set; }
    public List<NativeMenuItemSpec>? Children { get; set; }

    public static NativeMenuItemSpec Action(
        string id,
        string label,
        bool enabled = true,
        bool isChecked = false,
        bool danger = false,
        string? dotColor = null) => new()
        {
            Id = id,
            Label = label,
            Kind = "action",
            Enabled = enabled,
            Checked = isChecked,
            Danger = danger,
            DotColor = dotColor
        };

    public static NativeMenuItemSpec Separator() => new() { Kind = "separator" };

    public static NativeMenuItemSpec Submenu(
        string label,
        List<NativeMenuItemSpec> children,
        bool enabled = true) => new()
        {
            Label = label,
            Kind = "submenu",
            Enabled = enabled,
            Children = children
        };
}

internal static class NativeContextMenu
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true
    };

    private sealed record MenuPalette(
        Brush Background,
        Brush Border,
        Brush Foreground,
        Brush MutedForeground,
        Brush HoverBackground,
        Brush Accent,
        Brush Danger,
        Brush Separator);

    private static MenuPalette ResolvePalette()
    {
        var theme = ThemeStore.GetCurrent();
        var bg = ThemeStore.ParseBrush(
            theme.GetCssVar("--panel", theme.GetCssVar("--bg", "#1E1F23")),
            "#1E1F23");
        var border = ThemeStore.ParseBrush(
            theme.GetCssVar("--border", "#32353E"),
            "#32353E");
        var fg = ThemeStore.ParseBrush(
            theme.GetCssVar("--text", "#E8EAED"),
            "#E8EAED");
        var muted = ThemeStore.ParseBrush(
            theme.GetCssVar("--muted", "#8D93A0"),
            "#8D93A0");
        var isDark = bg is SolidColorBrush sb
            && (sb.Color.R * 0.299 + sb.Color.G * 0.587 + sb.Color.B * 0.114) < 128;
        var hover = ThemeStore.ParseBrush(
            theme.TitleBar.Hover,
            isDark ? "rgba(255, 255, 255, 0.08)" : "rgba(0, 0, 0, 0.06)");
        var accent = ThemeStore.ParseBrush(
            theme.GetCssVar("--accent", "#E23D3D"),
            "#E23D3D");
        var danger = ThemeStore.ParseBrush(
            theme.GetCssVar("--danger", "#E55353"),
            "#E55353");
        var sep = ThemeStore.ParseBrush(
            theme.TitleBar.Divider,
            isDark ? "rgba(255, 255, 255, 0.08)" : "rgba(0, 0, 0, 0.08)");
        return new MenuPalette(bg, border, fg, muted, hover, accent, danger, sep);
    }

    public static ContextMenu CreateEmpty()
    {
        var palette = ResolvePalette();
        return CreateStyledMenu(palette);
    }

    public static void Populate(
        ContextMenu menu,
        IEnumerable<NativeMenuItemSpec> items,
        Action<string> onSelect)
    {
        var palette = ResolvePalette();
        ApplyMenuStyle(menu, palette);
        menu.Items.Clear();
        AddItems(menu.Items, items, palette, onSelect);
    }

    public static ContextMenu Build(
        IEnumerable<NativeMenuItemSpec> items,
        Action<string> onSelect)
    {
        var palette = ResolvePalette();
        var menu = CreateStyledMenu(palette);
        AddItems(menu.Items, items, palette, onSelect);
        return menu;
    }

    public static bool TryHandleWebMessage(Window owner, WebView2 browser, string message)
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
                return TryHandleRoot(owner, browser, nested.RootElement);
            }

            return TryHandleRoot(owner, browser, root);
        }
        catch
        {
            return false;
        }
    }

    private static bool TryHandleRoot(Window owner, WebView2 browser, JsonElement root)
    {
        if (root.ValueKind != JsonValueKind.Object)
            return false;
        if (!root.TryGetProperty("type", out var typeEl) || typeEl.GetString() != "showNativeContextMenu")
            return false;

        var requestId = root.TryGetProperty("requestId", out var reqEl) ? (reqEl.GetString() ?? "") : "";
        var items = new List<NativeMenuItemSpec>();
        if (root.TryGetProperty("items", out var itemsEl) && itemsEl.ValueKind == JsonValueKind.Array)
        {
            try
            {
                items = JsonSerializer.Deserialize<List<NativeMenuItemSpec>>(itemsEl.GetRawText(), JsonOptions) ?? [];
            }
            catch
            {
                items = [];
            }
        }

        if (items.Count == 0)
        {
            PostResult(browser, requestId, null);
            return true;
        }

        owner.Dispatcher.InvokeAsync(() =>
        {
            var selectedId = (string?)null;
            var responded = false;

            var menu = Build(items, id =>
            {
                if (responded)
                    return;
                responded = true;
                selectedId = id;
                PostResult(browser, requestId, id);
            });

            menu.Placement = PlacementMode.MousePoint;
            menu.PlacementTarget = browser;
            menu.Closed += (_, _) =>
            {
                if (!responded)
                {
                    responded = true;
                    PostResult(browser, requestId, selectedId);
                }
            };
            menu.IsOpen = true;
        });

        return true;
    }

    private static void PostResult(WebView2 browser, string requestId, string? itemId)
    {
        if (browser.CoreWebView2 == null)
            return;
        var json = JsonSerializer.Serialize(new
        {
            type = "nativeContextMenuResult",
            requestId,
            itemId
        }, JsonOptions);
        browser.CoreWebView2.PostWebMessageAsJson(json);
    }

    private static ContextMenu CreateStyledMenu(MenuPalette palette)
    {
        var menu = new ContextMenu
        {
            HasDropShadow = false,
            SnapsToDevicePixels = true
        };
        ApplyMenuStyle(menu, palette);
        return menu;
    }

    private static void ApplyMenuStyle(ContextMenu menu, MenuPalette palette)
    {
        menu.Background = palette.Background;
        menu.BorderBrush = palette.Border;
        menu.Foreground = palette.Foreground;
        menu.Template = BuildContextMenuTemplate(palette);
    }

    private static void AddItems(
        ItemCollection target,
        IEnumerable<NativeMenuItemSpec> specs,
        MenuPalette palette,
        Action<string> onSelect)
    {
        var itemTemplate = BuildMenuItemTemplate(palette);
        var sepStyle = BuildSeparatorStyle(palette);

        foreach (var spec in specs)
        {
            if (spec == null)
                continue;

            if (string.Equals(spec.Kind, "separator", StringComparison.OrdinalIgnoreCase))
            {
                target.Add(new Separator { Style = sepStyle });
                continue;
            }

            var isSubmenu = string.Equals(spec.Kind, "submenu", StringComparison.OrdinalIgnoreCase)
                || (spec.Children != null && spec.Children.Count > 0);

            var mi = new MenuItem
            {
                Header = BuildHeaderContent(spec, palette),
                IsEnabled = spec.Enabled,
                IsCheckable = false,
                IsChecked = spec.Checked,
                Foreground = spec.Danger ? palette.Danger : palette.Foreground,
                FontSize = 13,
                Template = itemTemplate,
                SnapsToDevicePixels = true
            };

            if (isSubmenu && spec.Children != null && spec.Children.Count > 0)
            {
                AddItems(mi.Items, spec.Children, palette, onSelect);
            }
            else if (!string.IsNullOrEmpty(spec.Id))
            {
                var capturedId = spec.Id;
                mi.Click += (_, _) => onSelect(capturedId);
            }

            target.Add(mi);
        }
    }

    private static object BuildHeaderContent(NativeMenuItemSpec spec, MenuPalette palette)
    {
        var panel = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            VerticalAlignment = VerticalAlignment.Center
        };

        if (spec.Checked)
        {
            panel.Children.Add(new TextBlock
            {
                Text = "✓",
                FontSize = 12,
                FontWeight = FontWeights.SemiBold,
                Foreground = palette.Accent,
                Margin = new Thickness(0, 0, 7, 0),
                VerticalAlignment = VerticalAlignment.Center
            });
        }

        if (!string.IsNullOrWhiteSpace(spec.DotColor))
        {
            var dotBrush = ThemeStore.ParseBrush(spec.DotColor, "#888888");
            panel.Children.Add(new Ellipse
            {
                Width = 8,
                Height = 8,
                Fill = dotBrush,
                Margin = new Thickness(0, 0, 7, 0),
                VerticalAlignment = VerticalAlignment.Center
            });
        }

        panel.Children.Add(new TextBlock
        {
            Text = spec.Label ?? "",
            VerticalAlignment = VerticalAlignment.Center,
            TextTrimming = TextTrimming.CharacterEllipsis,
            MaxWidth = 240
        });

        return panel;
    }

    private static ControlTemplate BuildContextMenuTemplate(MenuPalette palette)
    {
        var template = new ControlTemplate(typeof(ContextMenu));
        var outer = new FrameworkElementFactory(typeof(Border));
        outer.SetValue(Border.BackgroundProperty, palette.Background);
        outer.SetValue(Border.BorderBrushProperty, palette.Border);
        outer.SetValue(Border.BorderThicknessProperty, new Thickness(1));
        outer.SetValue(Border.CornerRadiusProperty, new CornerRadius(8));
        outer.SetValue(Border.PaddingProperty, new Thickness(4));
        outer.SetValue(Border.MinWidthProperty, 168.0);
        outer.SetValue(Border.MarginProperty, new Thickness(6));
        outer.SetValue(Border.EffectProperty, new DropShadowEffect
        {
            Color = Colors.Black,
            BlurRadius = 14,
            ShadowDepth = 4,
            Opacity = 0.35
        });

        var itemsPresenter = new FrameworkElementFactory(typeof(ItemsPresenter));
        itemsPresenter.SetValue(System.Windows.Input.KeyboardNavigation.DirectionalNavigationProperty,
            System.Windows.Input.KeyboardNavigationMode.Cycle);
        outer.AppendChild(itemsPresenter);

        template.VisualTree = outer;
        return template;
    }

    private static Style BuildSeparatorStyle(MenuPalette palette)
    {
        var style = new Style(typeof(Separator));
        var template = new ControlTemplate(typeof(Separator));
        var line = new FrameworkElementFactory(typeof(Border));
        line.SetValue(Border.HeightProperty, 1.0);
        line.SetValue(Border.BackgroundProperty, palette.Separator);
        line.SetValue(Border.MarginProperty, new Thickness(8, 4, 8, 4));
        template.VisualTree = line;
        style.Setters.Add(new Setter(Control.TemplateProperty, template));
        return style;
    }

    private static ControlTemplate BuildMenuItemTemplate(MenuPalette palette)
    {
        var template = new ControlTemplate(typeof(MenuItem));

        var border = new FrameworkElementFactory(typeof(Border), "ItemBorder");
        border.SetValue(Border.BackgroundProperty, Brushes.Transparent);
        border.SetValue(Border.CornerRadiusProperty, new CornerRadius(5));
        border.SetValue(Border.PaddingProperty, new Thickness(10, 6, 10, 6));
        border.SetValue(Border.SnapsToDevicePixelsProperty, true);

        var grid = new FrameworkElementFactory(typeof(Grid));
        var colContent = new FrameworkElementFactory(typeof(ColumnDefinition));
        colContent.SetValue(ColumnDefinition.WidthProperty, new GridLength(1, GridUnitType.Star));
        var colArrow = new FrameworkElementFactory(typeof(ColumnDefinition));
        colArrow.SetValue(ColumnDefinition.WidthProperty, GridLength.Auto);
        grid.AppendChild(colContent);
        grid.AppendChild(colArrow);

        var header = new FrameworkElementFactory(typeof(ContentPresenter));
        header.SetValue(ContentPresenter.ContentSourceProperty, "Header");
        header.SetValue(FrameworkElement.VerticalAlignmentProperty, VerticalAlignment.Center);
        header.SetValue(Grid.ColumnProperty, 0);
        grid.AppendChild(header);

        var arrow = new FrameworkElementFactory(typeof(TextBlock), "SubmenuArrow");
        arrow.SetValue(TextBlock.TextProperty, "›");
        arrow.SetValue(TextBlock.FontSizeProperty, 14.0);
        arrow.SetValue(TextBlock.ForegroundProperty, palette.MutedForeground);
        arrow.SetValue(FrameworkElement.MarginProperty, new Thickness(14, -1, 0, 0));
        arrow.SetValue(FrameworkElement.VerticalAlignmentProperty, VerticalAlignment.Center);
        arrow.SetValue(UIElement.VisibilityProperty, Visibility.Collapsed);
        arrow.SetValue(Grid.ColumnProperty, 1);
        grid.AppendChild(arrow);

        var popup = new FrameworkElementFactory(typeof(Popup), "PART_Popup");
        popup.SetValue(Popup.AllowsTransparencyProperty, true);
        popup.SetValue(Popup.PlacementProperty, PlacementMode.Right);
        popup.SetValue(Popup.HorizontalOffsetProperty, -4.0);
        popup.SetValue(Popup.VerticalOffsetProperty, -5.0);
        popup.SetValue(Popup.FocusableProperty, false);
        popup.SetBinding(Popup.IsOpenProperty, new System.Windows.Data.Binding("IsSubmenuOpen")
        {
            RelativeSource = new System.Windows.Data.RelativeSource(System.Windows.Data.RelativeSourceMode.TemplatedParent)
        });

        var subBorder = new FrameworkElementFactory(typeof(Border));
        subBorder.SetValue(Border.BackgroundProperty, palette.Background);
        subBorder.SetValue(Border.BorderBrushProperty, palette.Border);
        subBorder.SetValue(Border.BorderThicknessProperty, new Thickness(1));
        subBorder.SetValue(Border.CornerRadiusProperty, new CornerRadius(8));
        subBorder.SetValue(Border.PaddingProperty, new Thickness(4));
        subBorder.SetValue(Border.MinWidthProperty, 160.0);
        subBorder.SetValue(Border.MarginProperty, new Thickness(6));
        subBorder.SetValue(Border.EffectProperty, new DropShadowEffect
        {
            Color = Colors.Black,
            BlurRadius = 14,
            ShadowDepth = 4,
            Opacity = 0.35
        });

        var subScroll = new FrameworkElementFactory(typeof(ScrollViewer));
        subScroll.SetValue(ScrollViewer.VerticalScrollBarVisibilityProperty, ScrollBarVisibility.Auto);
        subScroll.SetValue(ScrollViewer.MaxHeightProperty, 360.0);
        var subItems = new FrameworkElementFactory(typeof(ItemsPresenter));
        subScroll.AppendChild(subItems);
        subBorder.AppendChild(subScroll);
        popup.AppendChild(subBorder);
        grid.AppendChild(popup);

        border.AppendChild(grid);
        template.VisualTree = border;

        var highlightTrigger = new Trigger { Property = MenuItem.IsHighlightedProperty, Value = true };
        highlightTrigger.Setters.Add(new Setter(Border.BackgroundProperty, palette.HoverBackground, "ItemBorder"));
        template.Triggers.Add(highlightTrigger);

        var submenuTrigger = new Trigger { Property = MenuItem.RoleProperty, Value = MenuItemRole.SubmenuHeader };
        submenuTrigger.Setters.Add(new Setter(UIElement.VisibilityProperty, Visibility.Visible, "SubmenuArrow"));
        template.Triggers.Add(submenuTrigger);

        var disabledTrigger = new Trigger { Property = UIElement.IsEnabledProperty, Value = false };
        disabledTrigger.Setters.Add(new Setter(UIElement.OpacityProperty, 0.42, "ItemBorder"));
        template.Triggers.Add(disabledTrigger);

        return template;
    }
}
