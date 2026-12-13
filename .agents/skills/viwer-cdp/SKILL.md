---
name: viwer-cdp
description: 通过Chrome DevTools Protocol 附着并操作 Viwer 的 WebView2 界面
---

# Viwer CDP

调试口固定为 `http://127.0.0.1:27832`，用 MCP 服务器 `viwer`（`--browser-url=http://127.0.0.1:27832`）附着。

1. 先请求 `http://127.0.0.1:27832/json`；若未监听，则**仅启动一次** `Viwer.exe`，且必须使用后台守护模式（`IsDaemon: true`）配合 `Start-Process -Wait`（因 `Viwer.exe` 是 WinExe 窗口程序，不加 `-Wait` 或不设守护会导致命令结束时窗口被立即回收）：

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=27832 --remote-allow-origins=*"
Start-Process -FilePath "bin\Debug\net8.0-windows10.0.19041.0\Viwer.exe" -WorkingDirectory "bin\Debug\net8.0-windows10.0.19041.0" -Wait
```

2. `list_pages` → `select_page` 选中 `https://app.local/index.html`。
3. 只做轻量冒烟验证即可：确认页面能正常打开、`list_console_messages` 无报错、关键元素可渲染，无需逐项做全功能回归测试。不要对 WPF 托管的 WebView2 窗口调用 `close_page`（会卡住 CDP）。
