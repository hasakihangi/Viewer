# 前后端通信契约

完整方法签名以代码为单一事实源：
- 后端宿主：[Host/FileBridge.cs](file:///f:/CSharpProjects/Viewer/Host/FileBridge.cs)（挂载为 `window.chrome.webview.hostObjects.bridge`）
- 前端类型与封装：[web/src/types/bridge.ts](file:///f:/CSharpProjects/Viewer/web/src/types/bridge.ts)、[web/src/bridge.ts](file:///f:/CSharpProjects/Viewer/web/src/bridge.ts)

## 调用约定

- 宿主方法统一异步返回（绝大多数为 JSON 字符串），复杂参数以 JSON 字符串传入。
- 前端优先通过 `bridgeClient` 或 `parseBridgeJson` 解析，避免业务层散落裸 `JSON.parse`。

## Bridge 接口域

| 领域 | 后端实现 | 典型前缀 / 入口 |
|---|---|---|
| 文件与图片 | `FileBridge.cs`, `ImageClipboard.cs` | `listDirectory`, `neighborImage`, `stageImages`, `moveInto`, `copyInto` |
| 图片标签 | `ImageTagStore.cs` | `loadTags`, `createTag`, `setImageTag`, `filterImagesByTags` |
| 音视频与字幕 | `TagReader.cs`, `SubtitleReader.cs` | `scanPlaylist`, `scanVideoPlaylist`, `readSubtitles`, `read*Lyrics` |
| 词典与朗读 | `DictionaryService.cs`, `SpeechService.cs` | `listDictionaries`, `analyzeLines`, `lookupWord`, `speakWord` |
| 设置/主题/图标/快捷键/多语言 | `SettingsStore`, `ThemeStore`, `AppIcon`, `KeybindingsStore`, `Localizer` | `loadSettings`, `listThemes`, `getAppIconInfo`, `getKeybindings`, `getI18nPack` |
| 笔记与小窗 | `NotepadStore*.cs`, `NotepadWindow.xaml.cs` | `notepad*` |

## 双向 WebMessage 事件

- **WPF → 前端**：`themeChanged`、`languageChanged`、`openSettings`、`sidebarSideChanged`、`sidebarVisibilityChanged`、`dictionariesChanged`、`notepadExternalChange`、`notepadTreeChanged`、`quickNoteShown`、`quickNoteWillHide`、`noteTab*`、`foldersDropped`、`taskbarMediaAction`
- **前端 → WPF**：`noteTabsChanged`、`noteTabDetached`、`quickNoteHide`、`quickNoteStartDrag`、`htmlDrop`、`mediaTaskbarState`
