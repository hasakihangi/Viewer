# Viewer

本地 Windows 应用，基于 **.NET 10 WPF + WebView2**，前端使用 **TypeScript**（`web/src/` 编译为原生 ESM 输出至 `web/js/`）。

```
Viewer.csproj                   主项目（net10.0-windows）
start.bat                      构建并启动 Debug
src/                           WPF 窗口与后端源码（App / MainWindow / NotepadWindow / Host）
config/                        内置配置（i18n/、themes/、keybindings.json）
default-dicts/                 内置默认日语词典原始包
modules/                       内嵌类库（dict、i18n，均为 csharp + ts 双端模块）
web/src/                       前端 TypeScript 源码
web/js/                        tsc 编译产物（.gitignore，自动生成）
web/css/ / vendor/             样式与第三方库
docs/                          架构与速查文档
```

## 文档索引

- [docs/architecture.md](docs/architecture.md)：分层架构、构建链路与模块边界
- [docs/feature-map.md](docs/feature-map.md)：功能 → 文件定位速查
- [docs/config-and-storage.md](docs/config-and-storage.md)：数据目录、笔记磁盘格式与配置扩展
- [docs/keybindings.md](docs/keybindings.md)：分集合快捷键架构与覆盖配置
- [docs/bridge-contract.md](docs/bridge-contract.md)：前后端通信约定与消息类型
- [docs/note-syntax.md](docs/note-syntax.md)：笔记文件格式、块级/行内语法、转义与粘贴解析规则
- [docs/glossary.md](docs/glossary.md)：项目术语与前后端代码/DOM 命名对照

> 维护约定：调整模块边界、存储格式或通信契约时同步更新对应文档；不记录易变的功能细节。

## 开发与启动

- 前端脚本只在 `web/src/**/*.ts` 修改，禁止编辑 `web/js/`；相对导入需带 `.js` 扩展名。
- `dotnet build` 会自动编译 TS；也可单独运行 `tsc -p web/tsconfig.json --noEmit` 校验类型。
- 修改完成后：关闭正在运行的 `Viewer.exe` → 重新构建 → 成功启动即可，**无需自行走测试流程**（由用户测试）。仅在需要排查页面问题或用户明确要求时，再使用 CDP（见 `.agents/skills/viewer-cdp/SKILL.md`）。
- 启动 `Viewer.exe` 时需使用后台守护模式（`IsDaemon: true`）配合 `Start-Process -Wait`（`Viewer.exe` 为 WinExe 窗口程序，不加 `-Wait` 或不设守护会导致命令结束时窗口被立即回收）：

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=27832 --remote-allow-origins=*"
Start-Process -FilePath "bin\Debug\net10.0-windows10.0.19041.0\Viewer.exe" -WorkingDirectory "bin\Debug\net10.0-windows10.0.19041.0" -Wait
```
