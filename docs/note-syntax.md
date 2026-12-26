# 笔记语法说明

本文档以当前实现为单一事实源，整理 Viewer 笔记的文件格式、块级语法、行内语法、转义规则与粘贴解析行为。

> 核心实现位置：
> - 后端解析与落盘：[NotepadStore.Parser.cs](file:///f:/CSharpProjects/Viewer/src/Host/NotepadStore.Parser.cs)
> - 前端语法与序列化：[web/src/notepad/utils.ts](file:///f:/CSharpProjects/Viewer/web/src/notepad/utils.ts)、[editor.ts](file:///f:/CSharpProjects/Viewer/web/src/notepad/editor.ts)、[code-block.ts](file:///f:/CSharpProjects/Viewer/web/src/notepad/code-block.ts)、[mermaid.ts](file:///f:/CSharpProjects/Viewer/web/src/notepad/mermaid.ts)、[table-block.ts](file:///f:/CSharpProjects/Viewer/web/src/notepad/table-block.ts)、[clipboard.ts](file:///f:/CSharpProjects/Viewer/web/src/notepad/clipboard.ts)

---

## 1. 文件存储与 Frontmatter

- **纯文本笔记**：保存为 `<名称>.txt`（UTF-8 无 BOM）。
- **含图笔记**：粘贴或插入图片后自动转为 `<名称>.note/` 目录，内部包含 `<名称>.txt`、图片文件及可选的 `<图片名>.data.json` 标注文件（详见 [config-and-storage.md](config-and-storage.md)）。
- **YAML Frontmatter**：位于文件开头，由两行 `---` 包裹（后端最多扫描前 64 行）。保存时自动保留已有字段，若缺少 `create-time` 则自动补写：

```text
---
create-time: 2026-01-01 12:00:00
---
正文内容……
```

---

## 2. 块级语法速查

编辑器将笔记拆分为按行排列的块（`NoteBlock`），共支持 8 种块类型：

| 块类型 | `NoteBlock.type` | 输入触发方式 | 磁盘保存格式 | DOM Class |
|---|---|---|---|---|
| 普通文本 | `text` | 直接输入 | 原文（必要时行首转义） | `.np-text` |
| 标题（1–6 级） | `heading` | 行首输入 `>`~`>>>>>>` + `Space` | `> 标题` … `>>>>>> 标题` | `.np-heading.np-h1`…`np-h6` |
| 折叠闭合块 | `close` | 行首输入 `<`~`<<<<<<` + `Space` 或 `Enter` | `<` … `<<<<<<` | `.np-close` |
| 分割线 | `divider` | 输入 `---` + `Space` 或 `Enter` | `---` | `.np-divider` |
| 块级公式 | `math` | 输入 `$$公式$$` 或 `$$` + `Enter` | `$$` 多行包裹 | `.np-math-block` |
| 代码块 / Mermaid | `code` | 输入 ```` ```[lang] ```` + `Enter` | ```` ```[lang] ```` 围栏（保留前导 Tab） | `.np-code-block` |
| 表格块 | `table` | `@table` + `Enter` 或 Markdown 管道表头+分隔行 + `Enter` | `@table`…`@end` 或 Markdown 管道表格 | `.np-table-block` |
| 图片块 | `image` | 粘贴图片（或文件中写入 `@img`） | `@img <文件名>` | `.np-image` |

> 说明：`divider`、`math`、`code`、`table` 在后端解析层以普通 `text` 文本保存，由前端加载时按语法还原为交互式块；`heading`、`close`、`image` 由前后端共同解析。

---

## 3. 块级语法详解

### 3.1 标题与折叠闭合（`>` / `<`）

- **创建标题**：在普通文本行首输入 1–6 个 `>` 加一个空格（例如 `> 一级标题`、`>> 二级标题`），立即转为对应级别标题块。
- **退回文本**：光标在标题行首按 `Backspace`，标题转为普通文本块。
- **折叠区间**：输入与标题同级的 `<`~`<<<<<<` 加空格或 `Enter` 生成闭合块，与上方最近的同级标题配对（中间不能被更高级或同级标题打断）。
  - 配对成功后，标题获得 `.has-close` 状态，点击标题左侧折叠命中区即可展开/折叠中间所有块（`data-collapsed="true"`）。

```text
> 第一章
章节正文……
>> 1.1 小节
小节内容……
<<
<
```

### 3.2 分割线（`---`）

- 在空行输入 `---` 后按 `Space` 或 `Enter`，立即转为分割线块并在下方新建空文本行。
- 选中分割线后可按 `Backspace` / `Delete` 删除，按 `Enter` 在上方插入空行，`Shift+Enter` 在下方插入空行。

### 3.3 块级公式（`$$`，KaTeX）

- **单行触发**：直接输入 `$$E = mc^2$$` 立即渲染为块级公式。
- **多行触发**：输入 `$$` 后按 `Enter`，打开公式编辑框。
- **编辑与提交**：点击已渲染的公式块进入编辑态；按 `Ctrl+Enter`、`Esc` 或失焦提交渲染；内容清空提交则退回普通文本块。

```text
$$
\int_0^\infty e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}
$$
```

### 3.4 代码块与 Mermaid（```` ``` ````）

- **创建方式**：
  1. 行首（可带前导 `\t`）输入 ```` ``` ```` 或 ```` ```语言名 ```` 后按 `Enter`，创建空代码块。
  2. 若上方存在未闭合的 ```` ```[lang] ```` 文本行，在下方输入 ```` ``` ```` + `Enter` 会自动将中间所有行包裹为代码块。
- **修改语言**：双击代码块左上角的语言徽标（默认 `text`）可直接编辑语言标识，`Enter` 确认、`Esc` 取消。
- **内置语法高亮语言**：`code`、`c`/`h`/`cpp`/`c++`/`cc`/`cxx`/`hpp`/`hh`、`cs`/`c#`/`csharp`、`js`/`jsx`/`mjs`/`cjs`/`javascript`、`ts`/`tsx`/`mts`/`cts`/`typescript`、`java`、`go`/`golang`、`rust`/`rs`、`swift`、`kotlin`/`kt`、`php`、`dart`、`glsl`/`hlsl`/`wgsl`、`json`/`jsonc`、`python`/`py`。
- **Mermaid 图表**：语言设为 `mermaid` 时，自动渲染实时 SVG 预览（`.np-mermaid-preview`）；语法有效且失焦时自动折叠源码仅显示图表（点击可重新展开编辑），并随应用明暗主题自动重绘。
- **代码块内编辑特性**：
  - 独立撤销/重做栈（不与外部正文历史混杂）。
  - `Tab` / `Shift+Tab` 按 4 空格缩进/反缩进；`Enter` 自动继承缩进并在 `{}`/`()`/`[]` 间自动展开三行。
  - 自动补全并跳过闭合括号/引号；支持 Rider 风格智能分号 `;`（光标在行尾闭合括号前按 `;` 自动跳到行尾补分号）。
  - 支持行上/下移动、行上/下复制、代码块整体增减外层 Tab 缩进及退出代码块（具体键位见 [keybindings.md](keybindings.md) 的 `codeBlock` 集合）。
  - 空代码块内按 `Backspace` 可将其还原为普通文本行。

````text
```ts
const sum = (a: number, b: number) => a + b;
```
````

### 3.5 表格块（`@table` 与 Markdown 管道表格）

编辑器支持两种表格存储语法，加载与保存时各自保留原语法风格（`syntax: 'at' | 'md'`）以及前导 `\t` 缩进层级。

**方式 A：`@table` 语法**（`@table` + `Enter` 立即生成 2×2 表格；也支持 `@table` … `@end` + `Enter` 包裹已有文本行）：

```text
@table
列1	列2
值A	第一行<br>第二行
@end
```

- 单元格之间使用制表符 `\t` 分隔；单元格内换行序列化为 `<br>`。

**方式 B：Markdown 管道表格**（第一行写表头，第二行写分隔行 `| --- | --- |` 后按 `Enter` 实时转换）：

```text
| 名称 | 说明 |
| --- | --- |
| 示例 | 支持\|转义与<br>换行 |
```

- 单元格内的竖线 `|` 序列化时转义为 `\|`，换行序列化为 `<br>`。

**表格内编辑与交互**：
- `Tab` / `Shift+Tab` 在单元格间跳转（末格按 `Tab` 自动新增行）。
- `Enter` 跳至下一行同列（末行按 `Enter` 新增行；若末行为空行则删除该空行并退出表格）；`Shift+Enter` 单元格内换行；`Ctrl+Enter` / `Esc` 退出表格到下方文本行。
- 单元格内支持 `**加粗**`（失焦渲染，聚焦展开源码）。
- 点击行列手柄支持单选、`Ctrl`/`Shift` 多选、拖拽重排顺序、右键插入/删除行列；支持直接粘贴 Excel/TSV 多行多列文本自动扩展表格。

### 3.6 图片块（`@img`）与标注

- 在笔记中粘贴图片时，自动将图片保存到 `<名称>.note/` 目录并插入图片块，磁盘文本记为 `@img <文件名>`。
- **单击**选中图片块（可 `Ctrl+C` / `Ctrl+X` / `Delete` / `Enter` 插行）；**右键**可复制、剪切或删除。
- **双击**打开笔记图片标注灯箱（[note-lightbox.ts](file:///f:/CSharpProjects/Viewer/web/src/note-lightbox.ts)），支持绘制矩形框标注与非破坏性裁剪，数据保存在同目录 `<图片名>.data.json`。
- 编辑期间删除的图片会在当前进程会话内暂存至 `SessionAssetTrash`，通过撤销（`Ctrl+Z`）恢复图片块时可自动还原图片与标注文件。

### 3.7 Tab 缩进与纵向引导线

- 普通文本块、代码块与表格块均支持行首 `\t` 缩进（`--tab-level`）。
- 在普通文本中按 `Tab` / `Shift+Tab` 可缩进或反缩进当前行或选中的多行；按 `Enter` 自动继承当前行前导缩进；按 `Home` 在首个非空白字符与行首间切换。
- 当两个同级缩进行之间存在更深层级的非空行时，编辑器自动在对应缩进列绘制纵向缩进引导线。

---

## 4. 行内语法

以下行内语法仅在**普通文本块**中生效（表格单元格额外支持 `**加粗**`）：

| 语法 | 效果 | 转义方式 | 限制 |
|---|---|---|---|
| `$...$` | 行内数学公式（KaTeX） | `\$` | 不可跨行；内容不可为空或全空白；不匹配 `$$` |
| `**...**` | 加粗（`<strong>`） | `\*` | 不可跨行；内容不可为空 |

**渲染与编辑时机（所见即所得切换）**：
- 光标离开当前文本块或编辑器失焦时，自动渲染行内公式与加粗样式。
- 光标进入该文本块时，自动展开为原始 `$...$` / `**...**` 文本并尽量保持原字符偏移，便于直接修改。

---

## 5. 行首转义规则

由于 `>` 标题、`<` 闭合与 `@img` 图片由后端逐行解析，普通文本行若恰好以这些模式开头，保存时后端会自动在行首添加一个反斜杠 `\` 转义，加载时再剥离最外层 `\`：

- 触发转义正则：`^\\*(>{1,6}\s|<{1,6}\s*$|@img\s)`

| 编辑器中输入的普通文本 | 磁盘保存结果 | 重新加载后 |
|---|---|---|
| `> 这不是标题` | `\> 这不是标题` | `> 这不是标题`（普通文本） |
| `<<` | `\<<` | `<<`（普通文本） |
| `@img fake.png` | `\@img fake.png` | `@img fake.png`（普通文本） |
| `\> 字面反斜杠` | `\\> 字面反斜杠` | `\> 字面反斜杠`（普通文本） |

---

## 6. 粘贴解析与剪贴板行为

- **多行纯文本粘贴**（`insertPlainTextAtCaret`）会自动识别并转换为对应块：
  - `>`~`>>>>>>` 标题，以及 **Markdown `#`~`######` 标题**（自动剥离行尾闭合 `#`）
  - `<`~`<<<<<<` 闭合块、`---` 分割线
  - ```` ```[lang] ```` … ```` ``` ```` 代码块（保留前导 Tab）
  - `@table` … `@end` 表格与 Markdown 管道表格
  - `~~~` 波浪线围栏会被原样保留为普通文本，不解析内部标题/表格等语法。
- **单行文本粘贴**：插入后若整行匹配 `>` 标题或 `$$...$$` 单行公式，会自动转换。
- **图文混合剪贴板**：纯文本/单图直接走系统剪贴板；图文混选或多图同时写入内部剪贴板（保留块结构与图片引用）并同步系统剪贴板，详见 [config-and-storage.md](config-and-storage.md)。
