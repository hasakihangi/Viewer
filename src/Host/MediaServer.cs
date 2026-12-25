using System.Globalization;
using System.IO;
using System.Threading;
using Microsoft.Web.WebView2.Core;

namespace Viewer.Host;

/// <summary>
/// Serves local media at https://media.local. WebView2 reads a response stream from the
/// start and drains it completely, so each audio response is only the requested slice,
/// capped, instead of the rest of the file.
/// </summary>
internal static class MediaServer
{
    private const long AudioChunkBytes = 2 * 1024 * 1024;

    public static void Handle(CoreWebView2Environment environment, CoreWebView2WebResourceRequestedEventArgs args)
    {
        // CreateWebResourceResponse has to run on the UI thread that raised this event.
        if (TryThumb(args.Request.Uri, out var thumbPath, out var edge))
        {
            ServeThumb(environment, args, thumbPath, edge);
            return;
        }

        string? range = null;
        try
        {
            if (args.Request.Headers.Contains("Range"))
                range = args.Request.Headers.GetHeader("Range");
        }
        catch
        {
            range = null;
        }

        try
        {
            args.Response = Create(environment, args.Request.Method, args.Request.Uri, range);
        }
        catch
        {
            args.Response = TextResponse(environment, 500, "Error", "");
        }
    }

    private static void ServeThumb(
        CoreWebView2Environment environment,
        CoreWebView2WebResourceRequestedEventArgs args,
        string path,
        int edge)
    {
        var deferral = args.GetDeferral();
        var context = SynchronizationContext.Current;
        var method = args.Request.Method;
        ThreadPool.QueueUserWorkItem(_ =>
        {
            byte[]? bytes = null;
            try
            {
                bytes = ThumbCache.Get(path, edge);
            }
            catch
            {
                bytes = null;
            }

            void Finish()
            {
                try
                {
                    if (bytes == null)
                    {
                        if (File.Exists(path) && PathUtil.IsImage(path))
                        {
                            args.Response = Create(
                                environment,
                                method,
                                "https://media.local/f/" + Uri.EscapeDataString(path),
                                null);
                        }
                        else
                        {
                            args.Response = TextResponse(environment, 404, "Not Found", BaseHeaders("text/plain", 0));
                        }
                    }
                    else
                    {
                        Stream body = method.Equals("HEAD", StringComparison.OrdinalIgnoreCase)
                            ? new MemoryStream()
                            : new MemoryStream(bytes, writable: false);
                        args.Response = environment.CreateWebResourceResponse(
                            body,
                            200,
                            "OK",
                            BaseHeaders("image/jpeg", bytes.Length));
                    }
                }
                catch
                {
                    try
                    {
                        args.Response = TextResponse(environment, 500, "Error", "");
                    }
                    catch
                    {
                        // The request was cancelled before a response could be attached.
                    }
                }
                finally
                {
                    deferral.Complete();
                }
            }

            if (context != null)
                context.Post(_ => Finish(), null);
            else
                Finish();
        });
    }

    private static bool TryThumb(string requestUri, out string path, out int edge)
    {
        path = "";
        edge = ThumbCache.Edge;
        const string marker = "/t/";
        var index = requestUri.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
        if (index < 0)
            return false;

        var rest = requestUri[(index + marker.Length)..];
        var slash = rest.IndexOf('/');
        if (slash <= 0)
            return false;
        if (!int.TryParse(rest[..slash], NumberStyles.None, CultureInfo.InvariantCulture, out edge))
            return false;

        var encoded = rest[(slash + 1)..];
        var cut = encoded.IndexOf('?');
        if (cut >= 0)
            encoded = encoded[..cut];
        if (encoded.Length == 0)
            return false;

        try
        {
            path = Path.GetFullPath(Uri.UnescapeDataString(encoded));
        }
        catch
        {
            return false;
        }

        return (File.Exists(path) && PathUtil.IsBrowseMedia(path)) || Directory.Exists(path);
    }

    public static CoreWebView2WebResourceResponse Create(
        CoreWebView2Environment environment,
        string method,
        string requestUri,
        string? rangeHeader)
    {
        if (method.Equals("OPTIONS", StringComparison.OrdinalIgnoreCase))
        {
            return TextResponse(
                environment,
                204,
                "No Content",
                "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range\r\nAccess-Control-Max-Age: 86400\r\n");
        }

        if (!TryMap(requestUri, out var path))
            return TextResponse(environment, 404, "Not Found", BaseHeaders("text/plain", 0));

        var info = new FileInfo(path);
        var length = info.Length;
        var mime = Mime(path);
        var chunked = PathUtil.IsAudio(path) || PathUtil.IsVideo(path);
        var hasRange = TryParseRange(rangeHeader, length, out var start, out var end);

        if (hasRange && length > 0 && start >= length)
        {
            return TextResponse(
                environment,
                416,
                "Range Not Satisfiable",
                BaseHeaders(mime, 0) + "Content-Range: bytes */" + length.ToString(CultureInfo.InvariantCulture) + "\r\n");
        }

        if (!hasRange)
        {
            start = 0;
            end = length;
        }

        var capped = false;
        if (chunked && end - start > AudioChunkBytes)
        {
            end = start + AudioChunkBytes;
            capped = true;
        }

        if (end < start)
            end = start;

        var count = end - start;
        Stream body;
        if (method.Equals("HEAD", StringComparison.OrdinalIgnoreCase) || count == 0)
        {
            body = new MemoryStream();
        }
        else if (PathUtil.IsImage(path) && !hasRange && count <= 32 * 1024 * 1024)
        {
            using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            var buffer = new byte[count];
            var totalRead = 0;
            while (totalRead < buffer.Length)
            {
                var n = fs.Read(buffer, totalRead, buffer.Length - totalRead);
                if (n <= 0)
                    break;
                totalRead += n;
            }
            body = new MemoryStream(buffer, 0, totalRead, writable: false);
        }
        else
        {
            body = new SubrangeStream(path, start, count);
        }

        var wholeFile = start == 0 && end == length && !capped;
        var status = wholeFile ? 200 : 206;
        var reason = wholeFile ? "OK" : "Partial Content";
        var headers = BaseHeaders(mime, count);
        if (!wholeFile && length >= 0 && count > 0)
        {
            var last = end - 1;
            headers += "Content-Range: bytes "
                + start.ToString(CultureInfo.InvariantCulture)
                + "-"
                + last.ToString(CultureInfo.InvariantCulture)
                + "/"
                + length.ToString(CultureInfo.InvariantCulture)
                + "\r\n";
        }
        else if (!wholeFile)
        {
            headers += "Content-Range: bytes */" + length.ToString(CultureInfo.InvariantCulture) + "\r\n";
        }

        return environment.CreateWebResourceResponse(body, status, reason, headers);
    }

    private static bool TryMap(string requestUri, out string path)
    {
        path = "";
        const string marker = "/f/";
        var index = requestUri.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
        if (index < 0)
            return false;

        var encoded = requestUri[(index + marker.Length)..];
        var cut = encoded.IndexOf('?');
        if (cut >= 0)
            encoded = encoded[..cut];
        if (encoded.Length == 0)
            return false;

        string decoded;
        try
        {
            decoded = Uri.UnescapeDataString(encoded);
            path = Path.GetFullPath(decoded);
        }
        catch
        {
            return false;
        }

        if (!File.Exists(path))
            return false;
        return PathUtil.IsAudio(path) || PathUtil.IsVideo(path) || PathUtil.IsImage(path);
    }

    private static bool TryParseRange(string? header, long size, out long start, out long end)
    {
        start = 0;
        end = size;
        if (string.IsNullOrWhiteSpace(header))
            return false;

        header = header.Trim();
        if (!header.StartsWith("bytes=", StringComparison.OrdinalIgnoreCase))
            return false;

        var spec = header[6..].Split(',')[0].Trim();
        var dash = spec.IndexOf('-');
        if (dash < 0)
            return false;

        var left = spec[..dash];
        var right = spec[(dash + 1)..];
        if (left.Length == 0 && right.Length == 0)
            return false;

        if (left.Length == 0)
        {
            if (!long.TryParse(right, NumberStyles.None, CultureInfo.InvariantCulture, out var suffix) || suffix <= 0)
                return false;
            if (size <= 0)
            {
                start = 0;
                end = 0;
                return true;
            }

            if (suffix > size)
                suffix = size;
            start = size - suffix;
            end = size;
            return true;
        }

        if (!long.TryParse(left, NumberStyles.None, CultureInfo.InvariantCulture, out start) || start < 0)
            return false;
        if (right.Length == 0)
        {
            end = size;
            return true;
        }

        if (!long.TryParse(right, NumberStyles.None, CultureInfo.InvariantCulture, out var last) || last < start)
            return false;
        end = Math.Min(size, last + 1);
        return true;
    }

    private static string Mime(string path) => Path.GetExtension(path).ToLowerInvariant() switch
    {
        ".mp3" => "audio/mpeg",
        ".flac" => "audio/flac",
        ".wav" => "audio/wav",
        ".m4a" => "audio/mp4",
        ".aac" => "audio/aac",
        ".ogg" => "audio/ogg",
        ".mp4" or ".m4v" => "video/mp4",
        ".mov" => "video/quicktime",
        ".webm" => "video/webm",
        ".jpg" or ".jpeg" => "image/jpeg",
        ".png" => "image/png",
        ".webp" => "image/webp",
        ".gif" => "image/gif",
        ".bmp" => "image/bmp",
        _ => "application/octet-stream"
    };

    private static string BaseHeaders(string mime, long contentLength) =>
        "Content-Type: " + mime + "\r\n"
        + "Content-Length: " + contentLength.ToString(CultureInfo.InvariantCulture) + "\r\n"
        + "Accept-Ranges: bytes\r\n"
        + "Access-Control-Allow-Origin: *\r\n"
        + "Access-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length, Content-Type\r\n"
        + "Cache-Control: no-store\r\n";

    private static CoreWebView2WebResourceResponse TextResponse(
        CoreWebView2Environment environment,
        int status,
        string reason,
        string headers)
    {
        if (!headers.Contains("Content-Type", StringComparison.OrdinalIgnoreCase))
            headers = "Content-Type: text/plain\r\n" + headers;
        if (!headers.Contains("Content-Length", StringComparison.OrdinalIgnoreCase))
            headers += "Content-Length: 0\r\n";
        return environment.CreateWebResourceResponse(new MemoryStream(), status, reason, headers);
    }

    private sealed class SubrangeStream : Stream
    {
        private readonly FileStream _file;
        private readonly long _start;
        private readonly long _length;
        private readonly object _gate = new();
        private long _position;

        public SubrangeStream(string path, long start, long length)
        {
            _file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            _start = start;
            _length = length;
        }

        public override bool CanRead => true;
        public override bool CanSeek => true;
        public override bool CanWrite => false;
        public override long Length => _length;

        public override long Position
        {
            get { lock (_gate) return _position; }
            set { lock (_gate) _position = Math.Clamp(value, 0, _length); }
        }

        public override int Read(byte[] buffer, int offset, int count)
        {
            lock (_gate)
            {
                if (_position >= _length)
                    return 0;
                count = (int)Math.Min(count, _length - _position);
                _file.Position = _start + _position;
                var read = _file.Read(buffer, offset, count);
                _position += read;
                return read;
            }
        }

        public override long Seek(long offset, SeekOrigin origin)
        {
            lock (_gate)
            {
                var next = origin switch
                {
                    SeekOrigin.Begin => offset,
                    SeekOrigin.Current => _position + offset,
                    SeekOrigin.End => _length + offset,
                    _ => _position
                };
                _position = Math.Clamp(next, 0, _length);
                return _position;
            }
        }

        public override void Flush()
        {
        }

        public override void SetLength(long value) => throw new NotSupportedException();

        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

        protected override void Dispose(bool disposing)
        {
            if (disposing)
                _file.Dispose();
            base.Dispose(disposing);
        }
    }
}
