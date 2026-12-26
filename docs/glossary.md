# 项目术语与代码命名对照

本文档用于统一 Viewer 项目中的**日常中文称呼 / 界面术语**与**代码命名**（WPF 类、HTML 入口、TS 模块、DOM ID/Class、配置与存储路径），便于沟通需求与快速定位代码。

```mermaid
flowchart LR
    subgraph WIN["三大 WPF 窗口"]
        MW["主窗口<br/>MainWindow<br/>index.html"]
        NW["笔记新窗口 / 独立笔记窗口<br/>NotepadWindow<br/>index.html?mode=notepad"]
        QN["快速笔记窗口<br/>QuickNoteWindow<br/>quick-note.html"]
    end

    subgraph EDIT["写笔记的区域（共享 createNotepadController）"]
        E1["主栏编辑区 #notepadEditor"]
        E2["双栏副栏 #notepadEditorRight"]
        E3["灯箱侧边笔记 #lightboxNoteEditor"]
        E4["歌词/视频侧边笔记 #lyricsNoteEditor"]
        E5["快速笔记编辑区 #qnEditor"]
    end

    MW --> E1 & E2 & E3 & E4
    NW --> E1 & E2
    QN --> E5
```

---

## 1. 窗口与宿主（Windows & Hosts）

| 常用称呼 / 术语 | 说明 | 后端（`src/`） | 前端入口（`web/`） | 关键标识 |
|---|---|---|---|---|
| **主窗口** | 应用主界面，包含浏览、歌曲、视频、笔记全部视图 | `MainWindow.xaml(.cs)` | `index.html` + `src/main.ts` | `windowId = 'main'` |
| **笔记新窗口 / 独立笔记窗口** | 右键「在新窗口打开」或拖拽标签页分离出的独立窗口，带侧边栏与多标签栏 | `NotepadWindow.xaml(.cs)` | `index.html?mode=notepad` + `src/main.ts` | `isNotepadWindow === true`（`state.ts`） |
| **快速笔记窗口 / 悬浮窗** | 全局热键 `Alt+M` 随时呼出的置顶无边框小窗，用于速记与快速切换笔记 | `QuickNoteWindow.xaml(.cs)`、`GlobalHotkey.cs` | `quick-note.html` + `src/quick-note.ts` | `windowId = 'quick-note'` |
| **（遗留）单页笔记弹窗** | 旧版独立单笔记小窗页面，**当前 `NotepadWindow` 已改为加载 `index.html?mode=notepad`，不再导航到此页** | — | `notepad-popup.html` + `src/notepad-popup.ts` | `#popupEditor` |
| **标题栏标签栏** | 主窗口与笔记新窗口顶部标题栏中的多笔记/相册标签页（支持拖拽分离/合并） | `NoteTabBarController.cs`、`NoteTabsPanel` | `src/notepad/tabs.ts` | WebMessage `noteTabsChanged` / `noteTab*` |
| **系统托盘** | 后台常驻托盘图标与菜单 | `Host/TrayIcon.cs` | — | — |
| **本地虚拟主机** | WebView2 映射的三个本地安全域名 | `MainWindow` / `MediaServer.cs` / `I18nServer.cs` | `mediaUrl()`（`state.ts`） | `app.local`（前端）、`media.local`（本地文件/缩略图）、`i18n.local`（多语言资源） |

---

## 2. 写笔记的区域与编辑器组成

项目中**所有写笔记的区域**均复用同一个块编辑器控制器工厂：`createNotepadController`（[web/src/notepad/editor.ts](file:///f:/CSharpProjects/Viewer/web/src/notepad/editor.ts)），统一使用 `.notepad-editor` 样式与相同的块级/行内语法。

### 2.1 全部写笔记区域对照

| 常用称呼 | 所在位置与用途 | 外层容器 ID | 编辑区 ID | 底部留白区 ID | 驱动文件 |
|---|---|---|---|---|---|
| **主笔记编辑区（主栏 / 左栏）** | 主窗口 & 笔记新窗口的核心笔记编辑区 | `#notepadPrimaryPane` | `#notepadEditor` | `#notepadTail` | `web/src/notepad.ts` |
| **双栏链接笔记区（副栏 / 右栏）** | 存在双栏链接关系时并排显示的第二篇笔记编辑区 | `#notepadSecondaryPane` | `#notepadEditorRight` | `#notepadTailRight` | `web/src/notepad.ts` |
| **快速笔记编辑区** | `Alt+M` 快速笔记悬浮窗中的编辑区 | `#qnScroll` | `#qnEditor` | `#qnTail` | `web/src/quick-note.ts` |
| **图片灯箱侧边笔记区** | 图片灯箱右侧分栏，查看/编辑当前图片关联笔记（含拖拽分隔条 `#lightboxNoteSplitter`） | `#lightboxNotePane` | `#lightboxNoteEditor` | `#lightboxNoteTail` | `web/src/pictures/lightbox.ts` |
| **歌词/视频侧边笔记区** | 歌词或视频阅读页右侧可折叠笔记栏（由 `#lyricsNoteToggle` 控制展开/收起） | `#lyricsNotePane` | `#lyricsNoteEditor` | `#lyricsNoteTail` | `web/src/lyrics.ts` |
| **（遗留）弹窗笔记编辑区** | 旧版 `notepad-popup.html` 中的编辑区 | `.np-popup-scroll` | `#popupEditor` | `#popupTail` | `web/src/notepad-popup.ts` |

### 2.2 编辑器内部结构术语

| 术语 | 说明 | 代码 / DOM 标识 |
|---|---|---|
| **笔记纸张区** | 居中限宽的编辑内容容器（包裹编辑器与底部留白） | `.notepad-sheet`（快速笔记为 `.qn-sheet`） |
| **底部留白点击区** | 编辑器下方的空白区域，点击自动聚焦到末尾文本块 | `.notepad-tail`（`#notepadTail` 等） |
| **笔记块** | 编辑器的一级子元素，统一带 `data-type` 属性 | `.np-block`、`NoteBlock`（`web/src/types/notepad.ts`） |
| **原子块** | 非普通文本/标题的独立交互块（图片、闭合、分割线、公式、代码块、表格） | `isAtomicBlock()`（`editor.ts`） |
| **可选中原子块** | 单击整块高亮选中（`.selected`）的块：图片、闭合块、分割线 | `isSelectableAtomic()`（`editor.ts`） |
| **代码块输入层 / 高亮镜像层** | 代码块采用双层叠加：底层的语法高亮 `<pre>` 与顶层的 `plaintext-only` 输入层 | `.np-code-mirror` / `.np-code-input`（`code-block.ts`） |
| **Mermaid 预览区** | `mermaid` 语言代码块下方的 SVG 渲染容器，失焦时折叠源码 | `.np-mermaid-preview` / `.is-mermaid-collapsed`（`mermaid.ts`） |
| **编辑历史 / 撤销栈** | 按输入类型分组的块级撤销重做（代码块内部另有独立撤销栈） | `createHistoryManager`（`notepad/history.ts`） |

---

## 3. 主窗口视图与界面分区（Views & Layout）

| 常用称呼 / 界面术语 | 说明 | 前端模块（`web/src/`） | DOM ID / Class |
|---|---|---|---|
| **侧边栏** | 左侧（可切换至右侧）导航与列表区，支持标题栏按钮切换左右或隐藏 | `main.ts`、`MainWindow.xaml.cs` | `.sidebar`、`#sideScroll`、`SidebarSideButton` |
| **图片标签区** | 侧边栏中的自定义图片标签列表与新建入口 | `pictures/tags.ts` | `#tagSection`、`#tagItems`、`#addTagBtn` |
| **播放列表区** | 侧边栏中的歌曲/视频播放列表 | `media.ts` | `#playlistList`、`#playlistItems` |
| **笔记目录树** | 侧边栏中的懒加载笔记/文件夹/相册树（支持置顶、多选、拖拽、右键菜单） | `notepad.ts` | `#notepadTreeSection`、`#notepadTree`、`#notepadTreeMenu` |
| **浏览视图 / 图片视图** | 文件夹图片网格浏览、面包屑路径、标签筛选与相册浏览 | `pictures.ts` | `#viewPictures`、`#pictureGrid`、`#crumbs`、`#tagFilterBar` |
| **歌曲视图** | 音频播放列表与曲目表 | `media.ts` | `#viewSongs`、`#trackRows`、`#playlistCards` |
| **视频视图** | 视频播放列表、续播条与视频列表 | `media.ts` | `#viewVideos`、`#videoRows`、`#videoResumeBar` |
| **笔记视图** | 主窗口/独立窗口内的单栏或双栏笔记工作区 | `notepad.ts` | `#viewNotepad`、`#notepadPanes` |
| **歌词页 / 字幕阅读页** | 全屏沉浸式播放页，承载歌词滚动、视频舞台、字幕阅读、查词与跟读 | `lyrics.ts`、`video-layout.ts`、`media/subtitles.ts` | `#viewLyrics`、`#lyricsScroll`、`#lyricsBody` |
| **视频舞台** | `#viewLyrics` 内嵌的视频画面容器与底部字幕条 | `media/video-stage.ts`、`video-layout.ts` | `#videoStage`、`#videoFrame`、`#cueLine`、`#screen` |
| **图片浏览灯箱** | 全屏大图预览、缩放、左右切图及侧边图片笔记 | `pictures/lightbox.ts` | `#lightbox`、`#lightboxStage`、`#lightboxImage` |
| **底部播放栏** | 窗口底部全局进度条、当前歌词/字幕、播放模式与音量控制（可折叠隐藏） | `media.ts`、`lyrics.ts` | `#bottomBar`、`#bottomLyrics`、`#bottomBarToggle` |

---

## 4. 浮层、弹窗与工具组件（Overlays & Modals）

| 常用称呼 / 术语 | 说明 | 前端模块（`web/src/`） | DOM ID / Class |
|---|---|---|---|
| **笔记图片标注灯箱** | 双击笔记内图片打开的专用灯箱，支持画红框标注与裁剪（**区别于图片浏览灯箱 `#lightbox`**） | `note-lightbox.ts` | 动态创建（`.nlb-*`） |
| **命令面板** | 类似 VSCode 的全局快捷命令与笔记快速跳转浮层 | `palette.ts` | `#commandPalette`、`#paletteInput`、`#paletteList` |
| **快速笔记切换器** | 快速笔记窗口内按 MRU 顺序切换笔记的浮层 | `quick-note.ts` | `#qnSwitcher`、`#qnSwitcherList` |
| **快速笔记文件夹选择弹窗** | 设置快速笔记默认归属子目录的选择弹窗 | `notepad.ts` | `#quickNoteFolderModal`、`#qnFolderList` |
| **快捷键一览面板** | 只读快捷键搜索与分类速查弹窗 | `keybindings-panel.ts` | `#keybindingsModal`、`#keybindingsSearch` |
| **词典查词卡片** | 点击歌词/字幕中的日语词元弹出的释义与朗读浮卡 | `lyrics/dictionary-card.ts` | `#wordCard`、`#wordCardBody` |
| **词典管理弹窗** | 导入、启用/禁用、排序或恢复默认词典的弹窗 | `lyrics/dictionary-card.ts` | `#dictModal`、`#dictModalBody` |
| **单句跟读浮窗** | 调节单句循环句数、次数与停顿时间的悬浮控制面板 | `lyrics/sentence-repeat.ts` | `#repeatFloat`、`#sentenceRepeatBtn` |
| **设置弹窗** | 语言、调试模式、自定义应用图标设置弹窗 | `settings.ts` | `#settingsModal` |
| **图标裁剪弹窗** | 自定义应用图标时的裁剪与旋转弹窗 | `settings.ts` | `#iconCropModal`、`#iconCropCanvas` |
| **通用输入弹窗** | 新建/重命名文件夹、笔记、相册、标签的统一输入对话框 | `pictures.ts`（`openInputModal`） | `#inputModal`、`#inputModalField` |
| **弹窗栈与统一右键菜单** | 统一管理 `Escape` 关闭层级与上下文菜单定位 | `modal.ts` + `modules/modal/ts/` | `pushModal` / `showContextMenu` |

---

## 5. 数据、存储与功能概念

| 术语 | 说明 | 代码 / 磁盘命名 |
|---|---|---|
| **笔记根目录** | 用户关联的本地笔记库根文件夹 | 设置项 `notepadRootDirectory`、参数 `rootDir` |
| **纯文本笔记** | 无图片的笔记文件 | `<name>.txt`（`NotepadStore.cs`） |
| **含图笔记包** | 包含图片资产的笔记文件夹，对外呈现为单篇笔记 | `<name>.note/`（内含 `<name>.txt` 与图片） |
| **相册** | 笔记目录树中存放图片的特殊目录，点击在浏览视图打开 | `<name>.photo-album/`（`isAlbum`） |
| **双栏链接笔记 / 链接对** | 绑定成对的两篇笔记，打开其一自动在副栏并排打开另一篇 | `<root>/.note-data/links.json`、`NotepadStore.Links.cs`、`NotepadLinkPair` |
| **图片标注数据** | 笔记内图片的矩形标注框与非破坏性裁剪坐标 | `<image>.data.json`（`AnnotationRect`、`ImageCrop`） |
| **会话资产垃圾箱** | 进程内存暂存刚删除的笔记图片，供同会话 `Ctrl+Z` 恢复 | `SessionAssetTrash`（`NotepadStore.Parser.cs`） |
| **内部剪贴板** | 跨笔记复制粘贴图文混排块时使用的进程内剪贴板 | `NotepadStore.Clipboard.cs`、`notepadSetInternalClipboard` |
| **置顶笔记** | 目录树与快速笔记中固定排在顶部的笔记路径列表 | 设置项 `notepadPinnedNotes` |
| **跨窗口同步** | 某窗口保存笔记后通知其他非脏窗口自动刷新 | `sourceWindowId`、`NotepadStore.NoteChanged`、WebMessage `notepadExternalChange` |
| **快捷键作用域集合** | 分层隔离的快捷键命名空间 | `global`、`pictures`、`lightbox`、`media`、`notepad`、`codeBlock`（见 [keybindings.md](keybindings.md)） |
