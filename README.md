# SuperMarkdown

面向 Windows 的 Markdown 可视编辑器。应用源码位于 `src/app/`，正式发行线为 **Tauri 2 / Windows x64**，版本和下载见 [GitHub Releases](https://github.com/Chenzy-zero/SuperMarkdown/releases)。

当前已完成新建、打开、编辑、保存、另存为、关闭保护及未保存草稿恢复的文件操作闭环，并逐步实现了本地图片资源、查找替换与无损编辑保护。更完整的 Markdown 表格键盘操作、复杂选区和 Windows 输入法兼容性仍需实机验收。

## 下载与启动

下载 [SuperMarkdown 1.0.3 Windows x64 标准版](https://github.com/Chenzy-zero/SuperMarkdown/releases/download/v1.0.3/SuperMarkdown-1.0.3-windows-x64-setup.exe)。已安装 WebView2 可断网安装，缺少运行时需联网下载。

- [0.2.0 版本说明](docs/releases/0.2.0.md)
- [0.2.1 文件关联修复](docs/releases/0.2.1.md)
- [0.2.2 目录、拖拽与工具行](docs/releases/0.2.2.md)
- [0.2.3 目录跟随当前文件](docs/releases/0.2.3.md)
- [0.3.0 菜单、代码编辑与四套主题](docs/releases/0.3.0.md)
- [0.3.1 正文缩放与主题调整](docs/releases/0.3.1.md)
- [0.4.0 文档统计、编码与差异对比](docs/releases/0.4.0.md)
- [0.5.0 Tauri 2 Windows x64 正式版](https://github.com/Chenzy-zero/SuperMarkdown/releases/tag/v0.5.0)
- [0.6.0 Tauri 2 Windows x64 正式版](https://github.com/Chenzy-zero/SuperMarkdown/releases/tag/v0.6.0)
- [1.0.2 图片及 Mermaid 兼容性更新](docs/releases/1.0.2.md)
- [1.0.3 富文本复制、导出与启动优化](docs/releases/1.0.3.md)
- [文件保存与恢复说明](docs/saving-and-recovery.md)
- 历史 `v0.1.0` 是不支持正文保存的验证版本；升级前请先复制保留旧窗口中的内容。

已准备好的源码目录可双击 [启动SuperMarkdown.cmd](启动SuperMarkdown.cmd)。旧窗口不会自动加载源代码修改。

安装版会注册 `.md`、`.markdown`、`.mdown`、`.mkd`。安装完成页可打开 Windows 默认应用设置；应用左下方也提供“设置 Markdown 默认打开方式”。在系统设置中搜索 `.md` 并选择 SuperMarkdown，或右键 Markdown 文件 → 打开方式 → 选择其他应用 → SuperMarkdown → 始终。

Windows 要求通过系统界面确认默认应用，安装程序不能绕过已有的用户选择。设置后双击文档会直接打开对应内容；软件已运行时会在同一窗口中新开标签，重复打开同一文件会保留已有未保存修改。ZIP 版不执行安装注册，可通过系统“打开方式”选择解压后的 `SuperMarkdown.exe`。

## 常用操作

| 操作 | 入口 |
| --- | --- |
| 新建未命名文档 | 顶部“新建”或 Ctrl+N |
| 打开单个文本文件 | 顶部“打开”或 Ctrl+O |
| 浏览工作文件夹 | 左侧“打开文件夹” |
| 保存 | 顶部“保存”或 Ctrl+S |
| 另存为 | 顶部“另存为”或 Ctrl+Shift+S |
| 关闭当前文档 | 标签页 × 或 Ctrl+W |
| 切换可视编辑与源码 | 顶部模式按钮或 Ctrl+Shift+M |
| 撤销 / 重做 | Ctrl+Z / Ctrl+Y，Ctrl+Shift+Z 也可重做 |

Markdown 默认可视编辑，TXT、代码和其他文本原样显示。1.0.2 起支持授权工作文件夹内的普通相对路径 PNG、JPEG、GIF、WebP 图片、Mermaid 离线图表预览与 HTML/PDF 导出，以及本地 LaTeX 公式预览。公式导出仍以源码显示。

**文件重命名（#17 第一阶段）**：Windows Tauri 文件目录右键“重命名…”，支持无托管图片资源的普通文本文件在同目录重命名；已打开文档须处于已保存且磁盘未变化状态，标签页和历史保留；保留扩展名与原字节，不覆盖目标，不自动改写其他文档链接。详情见 [文件生命周期决策](docs/adr/0003-file-lifecycle.md)。目录右键支持打开、在右侧打开、新建 Markdown、复制路径、在文件夹中显示和刷新；也可在子目录直接创建 `.md` 文件。

双击文档或通过“打开”选择文件后，左侧显示该文件所在目录，可切换同级文本文件及展开子目录。也可从资源管理器直接拖入本地文本文件：在分屏中拖到哪侧，就在哪侧打开；一次可拖入多篇，已有未保存修改和另一侧文档会保留。

切换文件标签或点击左右编辑区时，左侧目录会跟随当前文件，显示其所在目录并高亮文件。同目录切换保留展开状态，快速切换时以最后选中的文件为准。未命名文档保留最近浏览目录；手动打开文件夹可先浏览，重新点击编辑区或切换文件后再跟随。若当前选择了“大纲”，保持该视图，文件目录在后台同步。

按 **Ctrl+F** 或“编辑 → 查找当前文档”打开本地查找栏，支持中英文、区分大小写、高亮所有匹配、结果计数，以及 Enter / Shift+Enter 或 ↑ / ↓ 导航。Esc 关闭查找并返回编辑区。可视编辑查找当前渲染文本；源码/TXT/代码查找编辑器的原始文本。查找不改写文件、不触发保存或撤销历史，完全断网可用。为避免长文卡顿，单次最多高亮前 2000 处匹配；复杂 Markdown 结构的跨块精确定位仍需后续真机验收。

按 **Ctrl+H** 或“编辑 → 替换当前文档”可替换当前匹配或一次性替换所有匹配。为了避免直接修改渲染后的 Markdown 导致链接、表格或格式标记损坏，Markdown 替换会切换到源码模式；预览与源码同步布局将自动选择右侧源码。替换只修改当前文档内存缓冲区，按 Ctrl+S 才保存到磁盘，Ctrl+Z 可撤销；全部替换独占一条撤销历史。大小写选项与 Ctrl+F 共用；替换文本按字面量处理，`$&`、`$1` 不会被解释成正则引用。**匹配超过 2000 处时拒绝全部替换**，避免只改前一部分而用户不知情；该功能不自动执行跨文件替换，也不支持正则替换。

**统一重命名与图片迁移**：已保存的标准插图文档通过目录树、标签或文件菜单自动预检、迁移预览及二次确认创建新文档和资源、备份旧文档并迁移标签身份；旧图片保留，撤销历史重新开始，详见图片管理说明。

**迁移图片并另存副本**：同目录预览并确认复制标准托管图片和改写新 Markdown 引用；原文档、旧资源均保留。复杂语法暂拒绝，详见 [图片管理](docs/image-assets.md)。

**图片资源检查（只读）**：在已保存 Markdown 的文件菜单中检查当前托管目录和已解析图片引用，报告缺失、格式异常及未检查项；不联网、不迁移、不清理文件。

**独立 HTML 导出**：Tauri 文件菜单可将当前未保存 Markdown 导出为单文件离线 HTML，内联固定样式、代码着色和受控本地图片，不改变源文件保存状态。公式和无法渲染的图表回退为可读源码；安全边界、限制与待验收项见 [HTML 导出](docs/html-export.md)。

**本地图片资产**：Tauri 版已增加“插入图片…”操作，先选择或保存 Markdown，再经系统文件对话框选取 PNG、JPEG、GIF、WebP（≤8 MiB）。图片存入与文档同级的 <文档名>.assets/，正文仅插入相对路径；重新打开时离线预览。未保存文档先保存，失败不写正文。可在 Markdown 编辑区按 **Ctrl+V** 粘贴 Windows 截图：自动导入同级资源目录并插入相对链接，普通文字粘贴不受影响。未命名文档会先要求保存。也可从 Windows 资源管理器将 PNG、JPEG、GIF 或 WebP 图片拖入 Markdown 编辑区，支持多图按顺序插入；混合拖入的文本文件仍按原有方式打开。图片拖入仅支持 Tauri 原生宿主，Electron 遗留验证宿主保持原有文件拖放行为。当前不会自动迁移另存为后的图片目录。详见 [图片管理与安全边界](docs/image-assets.md)。

顶部靠左的独立菜单行提供“文件 / 编辑 / 查看 / 主题”，并保留新建、保存、撤销、布局和模式的快捷按钮。文件名和路径单独显示在标签页下方；长路径自动省略，悬停可查看完整路径。

“查看”可选择文件目录、文档大纲或隐藏侧栏，也可切换编辑模式和分屏布局。左侧路径旁的 ↑ 返回当前浏览文件夹的上一级（类似 `cd ..`），正文不变；再次激活文件正文或切换标签后，目录继续跟随当前文件。

代码文件按语言进行本地语法着色，并显示行号。支持 JavaScript、TypeScript、Python、HTML、CSS、JSON、Shell 等；未识别的格式仍按普通文本编辑，不执行代码。此处提供语法着色，不包含 VS Code 的项目分析或智能补全。

在代码、TXT 或 Markdown 源码区选中多行，点击“多行输入”（或“编辑 → 多行同时输入”），每行行首会出现一个光标。输入 `#` 即同时给这些行加上 `#`，继续输入和删除也会同步作用于这些光标。按 Esc 退出，Ctrl+Z 撤销。Markdown 可视编辑时先切换源码再选择行；同步布局在右侧源码区操作。

“主题”提供 Codex 风格、Dark 深色、Anthropic 风格和科技灰。Codex 风格使用白底、蓝色线条图标，选中项图标与文字变黑；Anthropic 风格采用暖奶油与米色背景、深灰图标，正文使用 Georgia / 宋体等系统衬线体。代码和源码继续使用等宽字体。两套主题都调整了圆角正文面板与直边侧栏的拼接、标签和浮动菜单。旧版浅色和暖奶油设置会自动对应到这两套新外观。选择立即生效并在重启后保留，侧栏视图也会记忆。

正文缩放：按住 Ctrl 向上滚轮放大、向下滚轮缩小，每次调整 10 个百分点；菜单栏百分比下拉可选 50%～300%，Ctrl+0 恢复 100%。“查看”菜单也提供放大、缩小及恢复入口。缩放同时作用于两侧可视正文、Markdown 源码和代码编辑区，工具栏与目录不随之变大，不改写文本或产生未保存状态，比例在重启后保留。

“显示布局”提供单文件、双文件并排和“预览 + 源码同步”。两侧中间的竖线可拖动，双击恢复等宽；同步布局两侧可编辑且共用保存和撤销记录。

**Markdown 原文保护**：无编辑的浏览与模式切换不会重写源文件；在可视模式修改普通段落时，保持未编辑表格的原始空格与对齐记法，并保护 Mermaid / LaTeX 的原始围栏。重复文本和中文/Emoji 的跨模式光标映射已加强，但复杂嵌套结构、表格 Tab/Shift+Tab 与输入法仍需 Windows 真机验收。详见 [Markdown 无损往返与表格验收矩阵](docs/markdown-roundtrip-acceptance.md)。

状态栏展示当前活动文件的总行数、总字符数及编码。统计按 Markdown 源文计算，包含语法标记、空格和换行；空文档为 1 行、0 字符，末尾空行计入行数，CRLF 与 LF 均计一个换行字符。字符数按 Unicode 码点计算，因此单个中文或普通表情不按两个字符计算。

点击底部编码名称（或“文件 → 文件编码…”），可以选择“转换后保存”或“按指定编码重新读取”。支持 UTF-8、UTF-8 with BOM、UTF-16 LE/BE、ASCII、GBK、GB18030、Big5、Windows-1252 和 Latin-1。转换会保存当前编辑内容；不支持的字符会阻止写入，保留原文件。重新读取不改写磁盘，但要求先保存当前修改。无编码标记的文件只能推测编码，纯 ASCII 字节也可能自动显示为 UTF-8；显示不正确时可手动重新读取。一次窗口内按指定编码读取或保存后，后续保存沿用该编码。

双文件并排时，点击路径栏右侧“比较左右文档”（或“查看 → 比较左右文档”），以当前内容打开只读并排对比，包括未保存修改。左侧差异显示为红色，右侧为绿色，同时标明行内变化；摘要统计新增、删除与修改的差异块。F7 / Shift+F7 或按钮切换下一处 / 上一处。“返回编辑”保留原有布局、光标和内容；对比不执行合并或写回。比较忽略 CRLF/LF 的换行风格差异，保留其他空白差异；复杂大区域可能按块显示并给出提示。同篇文档的预览源码同步布局不作为两个文件进行比较。

有未保存修改时，关闭文件或系统窗口都会提供“保存 / 不保存 / 取消”。取消保存位置或保存失败均不会关闭文档。恢复草稿独立保存在用户数据目录，重启后提示是否恢复；草稿不会自动覆盖源文件。

## 开发（Tauri 2 主线）

SuperMarkdown 从 v0.5.0 起以 Tauri 2 作为 Windows 正式桌面端。开发环境建议使用 Windows 10 1803+ / Windows 11，并准备 Node.js 24、pnpm 11.25.0、Rust stable、Microsoft C++ Build Tools（MSVC）和 Microsoft Edge WebView2 Runtime。

首次安装依赖：

```powershell
pnpm install --frozen-lockfile --ignore-scripts
```

启动 Tauri 开发版（pnpm start 也使用此入口）：

```powershell
pnpm start
```

显式启动别名：

```powershell
pnpm dev:tauri
```

构建 Windows x64 NSIS 安装包：

```powershell
pnpm build:tauri
```

执行自动化检查：

```powershell
pnpm test
cargo test --locked --manifest-path src-tauri/Cargo.toml
cargo check --locked --manifest-path src-tauri/Cargo.toml
```

`pnpm dev:tauri` 和 `pnpm build:tauri` 使用固定版本 `@tauri-apps/cli@2.12.6`，Rust 依赖由 `src-tauri/Cargo.lock` 锁定。标准版缺失 WebView2 时联网安装。

### 历史 Electron 回归工具

Electron v0.4.0 的历史 Release 保留，但不再作为正式发行线。Electron 源码和依赖暂时保留，用于旧版行为对照、既有 UI 回归和兼容性排查，不代表后续正式包仍由 Electron 构建。

以下命令仅用于 Electron 兼容测试，不用于生成正式发行包：

```powershell
pnpm setup:electron
pnpm start:electron-legacy
pnpm test:app
pnpm test:startup
pnpm test:recovery
pnpm test:opening
pnpm dist:win
```

其中 `test:app` 使用真实 Electron 编辑器做旧版 UI 回归；`dist:win` 生成 Electron 安装包，仅用于历史版本对照。Tauri 的正式构建请使用 `pnpm build:tauri`。

Tauri v0.5.0 的历史验收项目见 [Tauri 0.5.0 验收清单](docs/tauri-0.5.0-acceptance.md)。正式版安装包尚未进行代码签名；安装、覆盖安装、文件关联、中文输入法、拖放和 WebView2 离线部署仍需在目标 Windows 设备验证。

## 项目资料

[需求](docs/requirements-v0.1.md) · [项目状态](docs/project-brief.md) · [历史技术验证](docs/technical-evaluation.md) · [界面迭代记录](docs/usability-fixes.md) · [术语](GLOSSARY.md) · [协作规则](AGENTS.md)

代码编辑组件的浏览器资源由 `pnpm build:editor` 在本地生成；`pnpm start`、`pnpm dist:win` 和首次 `pnpm setup:electron` 自动执行。调整 `src/editor/` 后，使用桌面启动脚本前先运行该构建命令。`pnpm test:workbench` 检查真实多光标输入、代码颜色、主题恢复及目录导航（使用隔离数据目录）。

`pnpm test:documents` 使用隔离文件检查行数字符数、实际编码字节、不可编码字符保护，以及两篇未保存文档的只读比较和差异跳转。


## Tauri 2 桌面主线（当前正式版 0.6.0）

Tauri 2 位于 `src-tauri/`，自 v0.5.0 起是唯一正式发行线。Electron v0.4.0 历史 Release 保留，Electron 源码暂用于兼容测试，不再发布新的 Electron 正式包。

开发、测试和打包命令见上方 [Tauri 2 开发说明](#开发tauri-2-主线)。正式应用标识为 `local.supermarkdown`，草稿与偏好写入 `%APPDATA%\local.supermarkdown`；从 `v0.4.0-tauri-poc.1` 迁移用户数据的步骤见 [docs/tauri.md](docs/tauri.md)。

正式发布由 `.github/workflows/tauri-release.yml` 管理：合入对应版本的发布标记文件或推送与应用版本一致的 `vX.Y.Z` Tag 后，自动执行版本校验、Rust/Node 测试、Windows NSIS 构建、SHA256 计算和 GitHub Release 上传。Tauri CLI 固定为 `@tauri-apps/cli@2.12.6`。

## 许可协议

本项目以 [MIT 许可证](LICENSE) 发布，Copyright (c) 2026 Chenzy-zero。

在保留版权声明和许可声明的前提下，可自由使用、修改、合并、发布、分发、再授权和销售本软件，包括商业用途；软件按“现状”提供，不附带任何明示或暗示的担保。完整条款见 [LICENSE](LICENSE)。


- **移动到目录**：目录树、标签及文件菜单支持同一授权工作区内无路径依赖的 Markdown/TXT 移动；目标目录必须已存在，保留文件名、编码和编辑历史，拒绝覆盖。带图片、链接或复杂路径依赖的文档暂不支持跨目录移动。


- **带托管图片的跨目录移动**：同工作区内标准独立插图文档自动进入资源迁移预览，保持文件名和正文原字节，复制资源并备份旧文档，保留旧图片；其他路径依赖及跨卷仍不支持。


- **工作区回收站**：目录树右键可将已关闭的文档移入工作区专属回收目录，保存原路径和内容校验信息，支持恢复原位且不覆盖；图片保留，不提供永久删除。


- **统一恢复管理**：新产生的带资源重命名、移动原文备份与删除记录共用回收站，可恢复原位置且不影响迁移后的新文档；历史无校验备份不自动导入。


- **工作区引用检查（只读）**：目录右键查看限量 Markdown 链接及图片引用，文件右键检查反向引用；本地解析、路径受控、显示未找到及未确认目标，不自动清理资源。


- **文件操作引用风险提示**：重命名、移动、移入回收站前显示限量工作区反向引用；发现风险或无法完成检查时需显式确认。不会自动修改其他文档链接。


## 1.0.0 发布记录

1.0.0 已正式发布，整合文件生命周期、PDF 打印及会话恢复；Windows 综合人工验收仍待完成。范围、限制和测试见 [1.0.0 发布门禁](docs/releases/1.0.0.md)。现有 v0.6.0 正式 Release 不受影响。


## Windows 离线安装包（1.0.1 起）

1.0.3 仅发布标准版，开发者可使用 `pwsh -File tools/build-tauri-installers.ps1 -StandardOnly` 单独打包标准版并生成校验文件（先运行 `node tools/prepare-tauri-frontend.cjs`）。历史离线安装包见 [v1.0.2](https://github.com/Chenzy-zero/SuperMarkdown/releases/tag/v1.0.2)。离线版使用内嵌 WebView2 Evergreen 离线安装程序，同一应用版本、标识和数据目录；缺少运行时时无需联网下载安装。构建环境仍需联网获取依赖。单独构建：`pnpm build:tauri:offline`；本地分别构建两包及校验文件：先 `node tools/prepare-tauri-frontend.cjs`，再 `pwsh -File tools/build-tauri-installers.ps1`（须使用干净输出目录）。目标 Windows 断网实测、权限及运行时更新边界见 [离线安装验收](docs/releases/1.0.1.md)。
