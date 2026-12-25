using System.IO;
using Microsoft.Web.WebView2.Core;

namespace Viewer.Host;

internal static class WebViewEnv
{
    private static readonly SemaphoreSlim Gate = new(1, 1);
    private static CoreWebView2Environment? _env;

    public static async Task<CoreWebView2Environment> GetOrCreateAsync()
    {
        if (_env != null)
            return _env;

        await Gate.WaitAsync();
        try
        {
            if (_env != null)
                return _env;

            var userData = AppPaths.WebView2Dir;
            Directory.CreateDirectory(userData);
            _env = await CoreWebView2Environment.CreateAsync(null, userData);
            return _env;
        }
        finally
        {
            Gate.Release();
        }
    }
}
