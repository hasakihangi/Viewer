using System.IO;
using System.Text;
using Microsoft.Web.WebView2.Core;

namespace Viewer.Host;

/// <summary>
/// Serves localized image assets on demand at https://i18n.local/img/{id}?lang={lang}.
/// </summary>
internal static class I18nServer
{
    public const string OriginPrefix = "https://i18n.local/";

    public static bool CanHandle(string? uri)
    {
        return !string.IsNullOrEmpty(uri) &&
               uri.StartsWith(OriginPrefix, StringComparison.OrdinalIgnoreCase);
    }

    public static void Handle(CoreWebView2Environment environment, CoreWebView2WebResourceRequestedEventArgs args)
    {
        try
        {
            args.Response = Create(environment, args.Request.Method, args.Request.Uri);
        }
        catch
        {
            args.Response = TextResponse(environment, 500, "Error", "");
        }
    }

    private static CoreWebView2WebResourceResponse Create(
        CoreWebView2Environment environment,
        string method,
        string requestUri)
    {
        if (!Uri.TryCreate(requestUri, UriKind.Absolute, out var uri))
            return TextResponse(environment, 400, "Bad Request", "");

        var path = uri.AbsolutePath;
        if (!path.StartsWith("/img/", StringComparison.OrdinalIgnoreCase))
            return TextResponse(environment, 404, "Not Found", "");

        var rawId = path["/img/".Length..];
        var id = Uri.UnescapeDataString(rawId).Trim('/');
        if (string.IsNullOrEmpty(id))
            return TextResponse(environment, 404, "Not Found", "");

        var lang = ReadQueryParam(uri.Query, "lang");
        if (!Localizer.TryResolveImageFile(id, lang, out var filePath, out var contentType))
            return TextResponse(environment, 404, "Not Found", "");

        var fileInfo = new FileInfo(filePath);
        if (!fileInfo.Exists)
            return TextResponse(environment, 404, "Not Found", "");

        Stream body = method.Equals("HEAD", StringComparison.OrdinalIgnoreCase)
            ? new MemoryStream()
            : new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);

        var headers =
            $"Content-Type: {contentType}\r\n" +
            $"Content-Length: {fileInfo.Length}\r\n" +
            "Cache-Control: no-cache\r\n" +
            "Access-Control-Allow-Origin: https://app.local";

        return environment.CreateWebResourceResponse(body, 200, "OK", headers);
    }

    private static string? ReadQueryParam(string query, string key)
    {
        if (string.IsNullOrEmpty(query))
            return null;

        var span = query.TrimStart('?');
        foreach (var pair in span.Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var idx = pair.IndexOf('=');
            if (idx <= 0)
                continue;
            var name = Uri.UnescapeDataString(pair[..idx]);
            if (string.Equals(name, key, StringComparison.OrdinalIgnoreCase))
                return Uri.UnescapeDataString(pair[(idx + 1)..]);
        }

        return null;
    }

    private static CoreWebView2WebResourceResponse TextResponse(
        CoreWebView2Environment environment,
        int status,
        string reason,
        string text)
    {
        var bytes = Encoding.UTF8.GetBytes(text);
        return environment.CreateWebResourceResponse(
            new MemoryStream(bytes, writable: false),
            status,
            reason,
            $"Content-Type: text/plain; charset=utf-8\r\nContent-Length: {bytes.Length}\r\nAccess-Control-Allow-Origin: https://app.local");
    }
}
