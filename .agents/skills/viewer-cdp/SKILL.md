---
name: viewer-cdp
description: 通过Chrome DevTools Protocol 附着并操作 Viewer 的 WebView2 界面
---

# Viewer CDP

仅在需要通过 CDP 排查 WebView2 页面问题或用户明确要求交互检查时使用。

调试口固定为 `http://127.0.0.1:27832`，用 MCP 服务器 `viewer`（`--browser-url=http://127.0.0.1:27832`）附着。

1. 先请求 `http://127.0.0.1:27832/json` 确认调试口已监听；若未运行，按 `AGENTS.md` 中的后台守护方式启动一次 `Viewer.exe`。
2. `list_pages` → `select_page` 选中 `https://app.local/index.html`。
3. 按需查看 `list_console_messages`、DOM 或执行排查操作；不要对 WPF 托管的 WebView2 窗口调用 `close_page`（会卡住 CDP）。
