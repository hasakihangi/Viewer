# 功能 → 文件定位速查

| 功能 | 前端（`web/src/`） | 后端（`src/` & `src/Host/`） | 样式（`web/css/`） |
|---|---|---|---|
| 图片浏览与相册 | `pictures.ts` | `FileBridge.Pictures.cs`, `ImageClipboard.cs`, `MediaServer.cs`, `ThumbCache.cs` | `base.css` |
| 图片灯箱 | `pictures/lightbox.ts` | `SettingsStore.cs`, `NotepadStore.cs` | `overlays.css` |
| 图片标签 | `pictures/tags.ts`, `main.ts` | `ImageTagStore.cs` | `base.css`, `overlays.css` |
| 音视频播放 | `media.ts`, `media/tree.ts`, `video-layout.ts` | `FileBridge.Media.cs`, `TagReader.cs`, `MediaServer.cs` | `player.css` |
| 字幕与阅读模式 | `media/subtitles.ts`, `lyrics.ts` | `SubtitleReader.cs` | `player.css` |
| 歌词与单句跟读 | `lyrics.ts`, `lyrics/sentence-repeat.ts` | `TagReader.cs` | `player.css` |
| 词典与朗读 | `lyrics/dictionary-card.ts` | `DictionaryService.cs`, `SpeechService.cs`, `modules/dict/` | `player.css`, `overlays.css` |
| 笔记目录、标签与标签页 | `notepad.ts`, `notepad/tabs.ts`, `notepad/tags.ts`, `notepad/links.ts`, `notepad/tree-metadata.ts`, `notepad/scroll-state.ts`, `notepad/quick-note-folder.ts`, `color-picker.ts`, `native-menu.ts` | `FileBridge.Notepad.cs`, `NotepadStore*.cs`, `NoteTabBarController.cs`, `NativeContextMenu.cs` | `notepad.css` |
| 笔记编辑器 | `notepad/editor.ts`, `notepad/caret.ts`, `notepad/folding.ts`, `notepad/save-engine.ts`, `notepad/utils.ts` | `NotepadStore.cs`, `NotepadStore.Parser.cs` | `notepad.css` |
| 笔记撤销与剪贴板 | `notepad/history.ts`, `notepad/clipboard.ts` | `NotepadStore.Clipboard.cs`, `NotepadStore.Parser.cs` | `notepad.css` |
| 笔记代码块、公式与 Mermaid | `notepad/code-block.ts`, `notepad/math-block.ts`, `notepad/mermaid.ts`, `notepad/preview-block.ts` | `NotepadStore.Parser.cs` | `notepad.css` |
| 笔记图片标注 | `note-lightbox.ts` | `NotepadStore.Parser.cs` | `overlays.css` |
| 独立笔记小窗 | `notepad-popup.ts` | `NotepadWindow.xaml.cs`, `MainWindow.xaml.cs` | `notepad.css` |
| 快速笔记悬浮窗（`Alt+M`） | `quick-note.ts`, `notepad.ts` | `QuickNoteWindow.xaml.cs`, `GlobalHotkey.cs`, `NotepadStore.cs` | `notepad.css` |
| 设置与图标 | `settings.ts` | `SettingsStore.cs`, `AppIcon.cs`, `Localizer.cs` | `overlays.css` |
| 命令面板与主题 | `palette.ts`, `theme.ts` | `ThemeStore.cs`, `config/themes/` | `overlays.css` |
| 快捷键与多语言 | `keybindings.ts`, `keybindings-panel.ts`, `i18n.ts` | `KeybindingsStore.cs`, `I18nServer.cs`, `config/i18n/strings.csv` | `overlays.css` |
| 弹窗栈与右键菜单管理 | `modal.ts`, `modules/modal/ts/` | — | `player.css`, `overlays.css` |
