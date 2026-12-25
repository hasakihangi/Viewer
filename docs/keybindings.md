# 快捷键架构与配置

采用**按作用域分集合 + 声明式注册表**设计；完整默认键位见 [config/keybindings.json](file:///f:/CSharpProjects/Viewer/config/keybindings.json) 或应用内快捷键面板（命令面板 →「查看快捷键」）。

## 架构

```mermaid
flowchart LR
    DEF["config/keybindings.json"] --> STORE["src/Host/KeybindingsStore.cs<br/>递归深度合并"]
    USR["%APPDATA%\Viewer\keybindings.json"] --> STORE
    STORE --> REG["web/src/keybindings.ts<br/>注册表与匹配器"]
    REG --> DISP["各作用域事件处理"]
    REG --> PANEL["web/src/keybindings-panel.ts<br/>只读速查面板"]
```

- **单一事实源**：`SHORTCUT_GROUPS` 与 `SHORTCUT_REGISTRY`（[web/src/keybindings.ts](file:///f:/CSharpProjects/Viewer/web/src/keybindings.ts)）统一维护动作 ID、所属集合、多语言键与默认键位。
- **作用域集合**：`global`、`pictures`、`lightbox`、`media`、`notepad`、`codeBlock`。
- **优先级（由内向外）**：弹窗 → `codeBlock` → `notepad` → `lightbox` → 当前视图（`pictures` / `media`）→ `global`。不同集合可安全复用同一按键；控件固有键（如弹窗 `Escape`）留在控件内处理。

## 用户自定义配置

在 `%APPDATA%\Viewer\keybindings.json` 按集合做**增量覆盖**（深度合并，无需复制未改项，重启生效）：

```json
{
  "global": {
    "quickOpen": "Ctrl+O"
  },
  "notepad": {
    "notepadRedo": ["Ctrl+Shift+Z", "Ctrl+Y"]
  }
}
```

- **值格式**：单键字符串或字符串数组；设为 `""` 或 `[]` 可禁用。
- **修饰键**：`Ctrl`、`Shift`、`Alt`、`Meta`，以 `+` 连接；支持 `Arrow*`、`Numpad*` 及常见符号键。
- **兼容**：仍自动兼容旧版顶层扁平配置。

## 新增快捷键

1. 在 `config/keybindings.json` 对应集合添加默认绑定。
2. 在 `web/src/keybindings.ts` 的 `KeybindingAction` 与 `SHORTCUT_REGISTRY` 注册。
3. 在 `config/i18n/strings.csv` 补充 `kb.act.<id>` 文案。
4. 在对应作用域通过 `matchesKeybinding(event, '<id>')` 响应（速查面板自动同步展示）。
