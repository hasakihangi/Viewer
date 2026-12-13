# Viwer

本地 Windows 应用，用 .NET 8 WPF 开窗口，界面画在一块铺满的 WebView2 里（普通 HTML / CSS / JS）。用来浏览本地图片、播放本地歌曲。

```
Viwer.csproj
App.xaml / MainWindow.xaml       窗口；主窗口里只有 WebView2
MainWindow.xaml.cs               WebView2 启动与宿主接入
start.bat                        构建并启动 Debug
Host/                            本地文件、媒体、标签、设置
web/                             界面（index.html、app.js、styles.css）
workspace/                       当前工作的文档、记录和状态
bin/  obj/                       构建输出
```

`workspace/` 里是正在进行的说明和进度。

## 验证

改完界面后，如需要测试, 优先选择用 CDP 附着 `http://127.0.0.1:27832` 做一个不截图的简单的检查，步骤见 `.agents/skills/viwer-cdp`。
