# 配置与本地存储

所有路径定义见 [src/Host/AppPaths.cs](file:///f:/CSharpProjects/Viewer/src/Host/AppPaths.cs)。

## 运行时数据目录

- **`%APPDATA%\Viewer\`**（用户配置）
  - `settings.json`：应用偏好与界面状态（权威字段见 `SettingsStore.cs`）
  - `tags.json`：图片标签与关联映射
  - `keybindings.json`：用户快捷键覆盖（详见 [docs/keybindings.md](keybindings.md)）
  - `themes/`：用户自定义主题 JSON
  - `app-icon.png` / `app-icon-meta.json`：自定义图标与裁剪元数据
- **`%LOCALAPPDATA%\Viewer\`**（本地缓存）
  - `dicts/*.db`：日语词典 SQLite 数据库
  - `thumbs/`：缩略图缓存
  - `WebView2/`：浏览器用户数据

## 笔记与相册格式

- **纯文本笔记**：`<name>.txt`（带 YAML frontmatter）。
- **含图笔记**：插入图片后自动转为 `<name>.note/` 目录，包含 `<name>.txt`（`@img <file>`）、图片文件及可选的 `<image>.data.json` 标注；编辑期删除的图片在会话内暂存以便撤销恢复。
- **相册**：`<name>.photo-album/`，存放复制进入的图片文件。
- **笔记库元数据**：`<root>/.note-data/links.json`（隐藏目录），保存笔记间的双栏链接相对路径对；重命名、移动或删除笔记时由后端自动同步维护。
- **剪贴板策略**：单文本/单图走系统剪贴板；图文混选走内部剪贴板（右键菜单提供显式写入系统剪贴板）。

## 扩展方式

- **主题**：在 `config/themes/` 或 `%APPDATA%\Viewer\themes\` 新增 JSON（可通过顶层 `mermaidTheme` 指定 Mermaid 内置主题：`default` / `dark` / `forest` / `neutral` / `base`，缺省按 `colorScheme` 回退）。
- **快捷键**：在 `config/keybindings.json` 或 `%APPDATA%\Viewer\keybindings.json` 配置，见 [docs/keybindings.md](keybindings.md)。
- **多语言**：编辑 `config/i18n/strings.csv`（`id,zh-CN,en,ja`）。
- **词典**：将 Yomitan `.zip` 或 JMdict `.json.zip` 放入 `default-dicts/`（首次启动自动导入，也可在词典管理面板导入、移除或恢复默认词典）。
