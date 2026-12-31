using System.Text.Json;
using System.Windows;
using System.Windows.Media;
using System.Windows.Shell;

namespace Viewer.Host;

internal sealed class TaskbarMediaController : IDisposable
{
    private readonly Action<string> _onAction;
    private readonly ThumbButtonInfo _prevButton;
    private readonly ThumbButtonInfo _playPauseButton;
    private readonly ThumbButtonInfo _nextButton;
    private readonly ImageSource _prevIcon;
    private readonly ImageSource _playIcon;
    private readonly ImageSource _pauseIcon;
    private readonly ImageSource _nextIcon;

    private bool _active;
    private string _kind = "none";
    private bool _playing;
    private bool _canStep;

    public TaskbarMediaController(Window window, Action<string> onAction)
    {
        _onAction = onAction;

        var glyphBrush = new SolidColorBrush(Color.FromRgb(95, 102, 114));
        glyphBrush.Freeze();

        _prevIcon = BuildIcon(glyphBrush, "M3.2,3.2 H4.9 V12.8 H3.2 Z M12.8,3.2 L6.0,8.0 L12.8,12.8 Z");
        _playIcon = BuildIcon(glyphBrush, "M4.5,2.8 L13.2,8.0 L4.5,13.2 Z");
        _pauseIcon = BuildIcon(glyphBrush, "M4.0,3.0 H6.6 V13.0 H4.0 Z M9.4,3.0 H12.0 V13.0 H9.4 Z");
        _nextIcon = BuildIcon(glyphBrush, "M3.2,3.2 L10.0,8.0 L3.2,12.8 Z M11.1,3.2 H12.8 V12.8 H11.1 Z");

        _prevButton = new ThumbButtonInfo
        {
            ImageSource = _prevIcon,
            Visibility = Visibility.Collapsed,
            IsEnabled = false
        };
        _prevButton.Click += (_, _) => _onAction("prev");

        _playPauseButton = new ThumbButtonInfo
        {
            ImageSource = _playIcon,
            Visibility = Visibility.Collapsed,
            IsEnabled = false
        };
        _playPauseButton.Click += (_, _) => _onAction("togglePlay");

        _nextButton = new ThumbButtonInfo
        {
            ImageSource = _nextIcon,
            Visibility = Visibility.Collapsed,
            IsEnabled = false
        };
        _nextButton.Click += (_, _) => _onAction("next");

        var info = window.TaskbarItemInfo ?? new TaskbarItemInfo();
        info.ThumbButtonInfos.Add(_prevButton);
        info.ThumbButtonInfos.Add(_playPauseButton);
        info.ThumbButtonInfos.Add(_nextButton);
        window.TaskbarItemInfo = info;

        RefreshLocalizedText();
    }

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
                return TryApplyJson(nested.RootElement);
            }

            return TryApplyJson(root);
        }
        catch
        {
            return false;
        }
    }

    public void RefreshLocalizedText()
    {
        var isVideo = string.Equals(_kind, "video", StringComparison.OrdinalIgnoreCase);
        _prevButton.Description = Localizer.T(isVideo ? "media.prevVideo" : "media.prevTrack");
        _playPauseButton.Description = Localizer.T(_playing ? "media.pause" : "media.play");
        _nextButton.Description = Localizer.T(isVideo ? "media.nextVideo" : "media.nextTrack");
    }

    public void Dispose()
    {
    }

    private bool TryApplyJson(JsonElement root)
    {
        if (root.ValueKind != JsonValueKind.Object)
            return false;
        if (!root.TryGetProperty("type", out var typeProp) || typeProp.GetString() != "mediaTaskbarState")
            return false;

        var active = root.TryGetProperty("active", out var activeProp) && activeProp.ValueKind == JsonValueKind.True;
        var kind = root.TryGetProperty("kind", out var kindProp) ? (kindProp.GetString() ?? "none") : "none";
        var playing = root.TryGetProperty("playing", out var playingProp) && playingProp.ValueKind == JsonValueKind.True;
        var canStep = root.TryGetProperty("canStep", out var stepProp) && stepProp.ValueKind == JsonValueKind.True;

        UpdateState(active, kind, playing, canStep);
        return true;
    }

    private void UpdateState(bool active, string kind, bool playing, bool canStep)
    {
        _active = active;
        _kind = kind;
        _playing = playing;
        _canStep = canStep;

        var vis = _active ? Visibility.Visible : Visibility.Collapsed;
        _prevButton.Visibility = vis;
        _playPauseButton.Visibility = vis;
        _nextButton.Visibility = vis;

        _prevButton.IsEnabled = _active && _canStep;
        _playPauseButton.IsEnabled = _active;
        _nextButton.IsEnabled = _active && _canStep;
        _playPauseButton.ImageSource = _playing ? _pauseIcon : _playIcon;
        RefreshLocalizedText();
    }

    private static ImageSource BuildIcon(Brush brush, string pathData)
    {
        var geometry = Geometry.Parse(pathData);
        geometry.Freeze();
        var group = new DrawingGroup();
        group.Children.Add(new GeometryDrawing(Brushes.Transparent, null, new RectangleGeometry(new Rect(0, 0, 16, 16))));
        group.Children.Add(new GeometryDrawing(brush, null, geometry));
        group.Freeze();
        var image = new DrawingImage(group);
        image.Freeze();
        return image;
    }
}
