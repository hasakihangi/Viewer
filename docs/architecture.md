# 架构与模块边界

基于 **.NET 10 WPF + WebView2**，前端以原生 ESM 运行，无前端框架和打包器。

## 分层与数据流

```mermaid
flowchart TB
    subgraph WPF["WPF 宿主 (.NET 10)"]
        MW["MainWindow / NotepadWindow<br/>窗口与多标签栏"]
        FB["src/Host/FileBridge.cs<br/>HostObject (bridge)"]
        SRV["本地虚拟主机<br/>app.local / media.local / i18n.local"]
        STORES["src/Host/*Store & Services"]
        MODS["modules/dict & modules/i18n"]
    end

    subgraph WEB["WebView2 前端 (web/src -> web/js)"]
        ENTRY["main.ts / notepad-popup.ts"]
        CORE["state.ts / bridge.ts / types/"]
        VIEWS["业务模块"]
    end

    ENTRY --> CORE --> VIEWS
    VIEWS <-->|"HostObject"| FB
    MW <-->|"WebMessage"| ENTRY
    FB --> STORES --> MODS
    VIEWS -->|"媒体与资源"| SRV
```

## 构建链路

1. `BuildI18nTs` / `BuildDictTs` / `BuildModalTs`：`modules/i18n/ts/src` → `web/vendor/i18n/`，`modules/dict/ts/src` → `web/vendor/dict/`，`modules/modal/ts/src` → `web/vendor/modal/`
2. `BuildWebTs`：`web/src/**/*.ts` → `web/js/**/*.js`（`strict: true`，不入库）
3. `.NET 10`：构建 `I18n.Core`、`Dict.Core` 与 `Viewer.exe`

## 模块职责

### 前端（`web/src/`）
| 路径 | 职责 |
|---|---|
| `types/` / `bridge.ts` | 前后端类型契约与 `bridge` 统一封装 |
| `state.ts` | 全局状态、DOM 引用、跨模块 `hooks` 与设置持久化 |
| `main.ts` | 入口、视图路由、全局快捷键与宿主消息分发 |
| `pictures.ts` + `pictures/` | 图片浏览、标签（`tags.ts`）与灯箱（`lightbox.ts`） |
| `media.ts` + `media/` | 音视频播放、字幕轨（`subtitles.ts`）与阅读布局（`video-layout.ts`） |
| `lyrics.ts` + `lyrics/` | 歌词与字幕阅读、词典查词（`dictionary-card.ts`）与跟读（`sentence-repeat.ts`） |
| `notepad.ts` + `notepad/` | 目录树、块编辑器（`editor.ts`）、历史（`history.ts`）、剪贴板（`clipboard.ts`）、代码块（`code-block.ts`）、标签（`tabs.ts`） |
| `notepad-popup.ts` / `quick-note.ts` / `note-lightbox.ts` | 独立笔记小窗入口 / 全局 `Alt+M` 快速笔记悬浮窗 / 笔记图片标注灯箱 |
| `settings.ts` / `palette.ts` / `theme.ts` / `keybindings*.ts` / `i18n.ts` / `modal.ts` | 设置、命令面板、主题、快捷键、多语言、弹窗栈与统一右键菜单（`modules/modal`） |

### 后端（`src/`）
| 路径 | 职责 |
|---|---|
| `src/MainWindow` / `src/NotepadWindow` / `src/QuickNoteWindow` / `src/GlobalHotkey.cs` / `src/NoteTabBarController` | 窗口宿主、全局快速笔记热键与悬浮窗、标题栏标签页与跨窗消息广播 |
| `src/Host/FileBridge.cs` | 暴露给 WebView2 的宿主接口 |
| `src/Host/NotepadStore*.cs` | 笔记读写、解析、资产与剪贴板 |
| `src/Host/MediaServer.cs` / `ThumbCache.cs` | 本地文件流与缩略图服务（`media.local`） |
| `src/Host/TagReader.cs` / `SubtitleReader.cs` | 音视频元数据、歌词与字幕解析 |
| `src/Host/ImageTagStore.cs` / `ImageClipboard.cs` | 图片标签与文件操作 |
| `src/Host/DictionaryService.cs` / `SpeechService.cs` | 词典（`modules/dict`）与 TTS 朗读 |
| `src/Host/SettingsStore.cs` / `ThemeStore.cs` / `KeybindingsStore.cs` / `AppIcon.cs` | 设置、主题、快捷键与图标 |
| `src/Host/I18nServer.cs` / `Localizer.cs` / `AppPaths.cs` | 多语言服务与路径定义 |

## 跨窗口同步

窗口保存笔记时携带 `sourceWindowId` → `NotepadStore` 落盘后触发 `NoteChanged` → 各 WPF 窗口通过 `PostWebMessageAsJson` 广播 `notepadExternalChange` → 非发起窗口且非脏状态时刷新。
