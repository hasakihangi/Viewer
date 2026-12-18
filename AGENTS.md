# Viwer

本地 Windows 应用，用 .NET 8 WPF 开窗口，界面画在一块铺满的 WebView2 里（普通 HTML / CSS / JS）。用来浏览本地图片、播放本地歌曲与视频，以及管理本地笔记（Notepad）。

```
Viwer.csproj
App.xaml / MainWindow.xaml       主窗口（内嵌 WebView2）
MainWindow.xaml.cs               主窗口 WebView2 启动与宿主接入
NotepadWindow.xaml / .xaml.cs    独立笔记小窗（支持置顶与跨窗同步）
start.bat                        构建并启动 Debug
Host/                            本地文件、媒体、标签、笔记存储、词典、主题、快捷键、设置
i18n/                            多语言文案（strings.csv）
web/                             界面（index.html、notepad-popup.html、styles.css、js/、config/、vendor/）
workspace/                       当前工作的文档、记录和状态
bin/  obj/                       构建输出
```

## Notepad（笔记功能）

- 后端在 `Host/NotepadStore.cs`（经 `Host/FileBridge.cs` 暴露给前端），前端核心在 `web/js/notepad.js` 与 `web/js/notepad-popup.js`。
- 笔记存储于关联的本地根目录：纯文本为 `<name>.txt`；插入图片后自动转为 `<name>.note/` 目录（内含 `<name>.txt`、图片文件及 `.data.json` 图片标注）；相册为 `<name>.photo-album/` 目录，可从“图片”和“标签”拖入复制内容，点击直接在图片视图打开。
- 编辑器支持块级内容（标题 `>`、闭合 `<`、图片与标注灯箱、代码块、KaTeX 行内/块级公式）、`Ctrl+上下` 滚动视图、独立小窗编辑与跨窗同步。
- 复制行为：单选文字或单张图片走系统剪贴板；同时选中文字与图片（或多图）时，普通 `Ctrl+C` 仅写入 Viwer 内部剪贴板供跨笔记 `Ctrl+V` 图文粘贴，右键菜单「复制到剪贴板」才会按历史剪贴板方式写入系统剪贴板。

## 验证

修改之后，如果应用正在运行, 则关闭当前应用重新构建启动; 如需要测试，优先选择用 CDP 附着 `http://127.0.0.1:27832` 做轻量的冒烟检查，步骤见 `.agents/skills/viwer-cdp`。
