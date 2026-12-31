# 项目术语表（Glossary）

本文档统一 Viewer 项目中的**中文称呼**与**英文术语**（英文命名与代码保持一致或紧密关联），用于需求沟通与概念消歧。功能与源码文件定位请查阅 [feature-map.md](feature-map.md)。

```mermaid
flowchart LR
    subgraph WIN["三大窗口 Windows"]
        MW["主窗口<br/>Main Window"]
        NW["独立笔记窗口<br/>Notepad Window"]
        QN["快速笔记悬浮窗<br/>Quick Note Window"]
    end

    subgraph EDIT["五处笔记编辑区 Note Editors"]
        E1["主栏编辑区<br/>Primary Note Editor"]
        E2["双栏副栏<br/>Secondary Note Editor"]
        E3["灯箱侧边笔记区<br/>Lightbox Note Pane"]
        E4["歌词/视频侧边笔记区<br/>Lyrics Note Pane"]
        E5["快速笔记编辑区<br/>Quick Note Editor"]
    end

    MW --> E1 & E2 & E3 & E4
    NW --> E1 & E2
    QN --> E5
```

---

## 1. 窗口与宿主（Windows & Hosts）

| 中文术语 | English | 说明 |
|---|---|---|
| **主窗口** | `Main Window` (`MainWindow`) | 应用主界面，包含浏览、歌曲、视频、笔记全部视图 |
| **独立笔记窗口 / 笔记新窗口** | `Notepad Window` (`NotepadWindow`) | 右键「在新窗口打开」或拖拽标签页分离出的独立笔记窗口，带侧边栏与多标签栏 |
| **快速笔记悬浮窗** | `Quick Note Window` (`QuickNoteWindow`) | 全局热键 `Alt+M` 随时呼出的置顶无边框小窗，用于速记与快速切换笔记 |
| **标题栏标签栏** | `Note Tab Bar` | 主窗口与独立笔记窗口顶部标题栏中的多笔记/相册标签页（支持拖拽分离/合并） |
| **系统托盘** | `Tray Icon` | 后台常驻托盘图标与菜单 |
| **本地虚拟主机** | `Virtual Host` | WebView2 映射的三个本地安全域名：`app.local`（前端）、`media.local`（本地文件/缩略图）、`i18n.local`（多语言资源） |

---

## 2. 笔记编辑区与编辑器结构（Note Editors & Structure）

项目中**五处写笔记的区域**均复用同一套块编辑器控制器（`createNotepadController`），共享相同的块级与行内语法。

### 2.1 五处笔记编辑区

| 中文术语 | English | 说明 |
|---|---|---|
| **主笔记编辑区（主栏 / 左栏）** | `Primary Note Editor` | 主窗口与独立笔记窗口的核心笔记编辑区 |
| **双栏链接笔记区（副栏 / 右栏）** | `Secondary Note Editor` | 存在双栏链接关系时并排显示的第二篇笔记编辑区 |
| **快速笔记编辑区** | `Quick Note Editor` | `Alt+M` 快速笔记悬浮窗中的编辑区 |
| **图片灯箱侧边笔记区** | `Lightbox Note Pane` | 图片浏览灯箱右侧分栏，查看/编辑当前图片关联笔记 |
| **歌词/视频侧边笔记区** | `Lyrics Note Pane` | 歌词页或视频阅读页右侧可折叠笔记栏 |

### 2.2 编辑器内部概念

| 中文术语 | English | 说明 |
|---|---|---|
| **笔记纸张区** | `Note Sheet` | 居中限宽的编辑内容容器（包裹编辑器与底部留白） |
| **底部留白点击区** | `Note Tail` | 编辑器下方的空白区域，点击自动聚焦到末尾文本块 |
| **笔记块** | `Note Block` | 编辑器的一级子元素，对应一条块级数据结构 |
| **原子块** | `Atomic Block` | 非普通文本/标题的独立交互块（图片、闭合、分割线、公式、代码块、表格） |
| **可选中原子块** | `Selectable Atomic Block` | 单击整块高亮选中的块：图片、闭合块、分割线 |
| **代码块双层结构（镜像层 / 输入层）** | `Code Block Mirror & Input` | 代码块底层语法高亮展示层与顶层纯文本输入层的叠加结构 |
| **Mermaid 预览区** | `Mermaid Preview` | `mermaid` 语言代码块下方的 SVG 渲染容器，失焦时折叠源码 |
| **编辑历史 / 撤销栈** | `History Manager` | 按输入类型分组的块级撤销重做（代码块内部另有独立撤销栈） |

---

## 3. 主窗口视图与界面分区（Views & Layout）

| 中文术语 | English | 说明 |
|---|---|---|
| **侧边栏** | `Sidebar` | 左侧（可切换至右侧或隐藏）导航与列表区 |
| **图片标签区** | `Image Tag Section` | 侧边栏中的自定义图片标签列表与新建入口 |
| **播放列表区** | `Playlist Section` | 侧边栏中的歌曲/视频播放列表 |
| **笔记目录树** | `Notepad Tree` | 侧边栏中的懒加载笔记/文件夹/相册树（支持置顶、多选、拖拽、右键菜单） |
| **浏览视图 / 图片视图** | `Pictures View` | 文件夹图片网格浏览、面包屑路径、标签筛选与相册浏览 |
| **歌曲视图** | `Songs View` | 音频播放列表与曲目表 |
| **视频视图** | `Videos View` | 视频播放列表、续播条与视频列表 |
| **笔记视图** | `Notepad View` | 主窗口与独立笔记窗口内的单栏或双栏笔记工作区 |
| **歌词页 / 字幕阅读页** | `Lyrics View` | 全屏沉浸式播放页，承载歌词滚动、视频舞台、字幕阅读、查词与跟读 |
| **视频舞台** | `Video Stage` | 歌词页内嵌的视频画面容器与底部字幕条 |
| **图片浏览灯箱** | `Image Lightbox` | 全屏大图预览、缩放、左右切图及侧边图片笔记 |
| **底部播放栏** | `Bottom Bar` | 窗口底部全局进度条、当前歌词/字幕、播放模式与音量控制（可折叠） |

---

## 4. 浮层与弹窗（Overlays & Modals）

| 中文术语 | English | 说明 |
|---|---|---|
| **笔记图片标注灯箱** | `Note Image Lightbox` | 双击笔记内图片打开的专用灯箱，支持画红框标注与裁剪（区别于图片浏览灯箱 `Image Lightbox`） |
| **命令面板** | `Command Palette` | 类 VSCode 的全局快捷命令与笔记快速跳转浮层 |
| **快速笔记切换器** | `Quick Note Switcher` | 快速笔记悬浮窗内按最近使用顺序（MRU）切换笔记的浮层 |
| **快速笔记文件夹弹窗** | `Quick Note Folder Modal` | 设置快速笔记默认归属子目录的选择弹窗 |
| **快捷键一览面板** | `Keybindings Panel` | 只读快捷键搜索与分类速查弹窗 |
| **主题面板** | `Theme Panel` | 浏览、搜索并切换应用配色主题的弹窗 |
| **右键菜单配置面板** | `Context Menus Panel` | 自定义各场景右键菜单项顺序、显隐与分隔线的弹窗 |
| **词典查词卡片** | `Word Card` | 点击歌词/字幕中的日语词元弹出的释义与朗读浮卡 |
| **词典管理弹窗** | `Dictionary Modal` | 导入、启用/禁用、排序或恢复默认词典的弹窗 |
| **单句跟读浮窗** | `Sentence Repeat Float` | 调节单句循环句数、次数与停顿时间的悬浮控制面板 |
| **设置弹窗** | `Settings Modal` | 语言、调试模式、自定义应用图标等全局设置弹窗 |
| **图标裁剪弹窗** | `Icon Crop Modal` | 自定义应用图标时的裁剪与旋转弹窗 |
| **通用输入弹窗** | `Input Modal` | 新建/重命名文件夹、笔记、相册、标签的统一输入对话框 |
| **弹窗栈与右键菜单** | `Modal Stack & Context Menu` | 统一管理 `Escape` 关闭层级与上下文菜单定位的浮层机制 |

---

## 5. 数据、存储与功能概念（Data & Concepts）

| 中文术语 | English | 说明 |
|---|---|---|
| **笔记根目录** | `Notepad Root Directory` | 用户关联的本地笔记库根文件夹 |
| **纯文本笔记** | `Plain Note` | 无图片的笔记文件（`<name>.txt`） |
| **含图笔记包** | `Note Bundle` | 包含图片资产的笔记文件夹（`<name>.note/`），对外呈现为单篇笔记 |
| **相册** | `Photo Album` | 笔记目录树中存放图片的特殊目录（`<name>.photo-album/`），点击在浏览视图打开 |
| **双栏链接笔记 / 链接对** | `Link Pair` (`NotepadLinkPair`) | 绑定成对的两篇笔记，打开其一自动在副栏并排打开另一篇 |
| **图片标注数据** | `Image Annotation & Crop` | 笔记内图片的矩形标注框与非破坏性裁剪坐标（`<image>.data.json`） |
| **会话资产垃圾箱** | `Session Asset Trash` | 进程内存暂存刚删除的笔记图片，供同会话 `Ctrl+Z` 恢复 |
| **内部剪贴板** | `Internal Clipboard` | 跨笔记复制粘贴图文混排块时使用的进程内剪贴板 |
| **置顶笔记** | `Pinned Notes` | 目录树与快速笔记中固定排在顶部的笔记列表 |
| **跨窗口同步** | `External Note Change Sync` | 某窗口保存笔记后通知其他非脏窗口自动刷新 |
| **快捷键作用域集合** | `Keybinding Scope` | 分层隔离的快捷键命名空间（`global`、`pictures`、`lightbox`、`media`、`notepad`、`codeBlock`，见 [keybindings.md](keybindings.md)） |
