# 打印/PDF 首阶段采用本地隔离打印预览

状态：实现候选，待 CI 和 Windows 真机验证（#12）。从 main 独立开发，不依赖 #17。

复用 #11 buildStandaloneHtml 的白名单静态 DOM、图片内联、资源限制及离线 CSS；不维护第二套 Markdown 解析，不使用外部浏览器、云转换或在线字体。Windows WebView2 支持打印对话框与 PrintToPdf，Tauri 文档建议 Windows 使用 window.print()，Rust WebviewWindow::print 在 wry 仅 macOS 支持（参考 https://learn.microsoft.com/en-us/microsoft-edge/webview2/how-to/print 与 https://docs.rs/tauri/latest/tauri/webview/struct.WebviewWindow.html）。

本阶段仅实现只读打印内容 iframe（sandbox allow-same-origin allow-modals，无脚本），从固定 HTML 快照切换 A4/Letter 和三档页边距；拦截预览导航、等待图片解码和字体就绪，显式按钮触发 iframe window.print()。原文档/保存基线/历史不变；取消预览释放快照。打印 CSS 针对标题、长代码、宽表、图片和重复表头，最终分页及页码仍由打印界面决定。仅打印界面选择 PDF 打印机/另存为 PDF，不能报告 PDF 保存成功、路径或取消状态，不宣称已实现原生直接 PDF 导出。实际 WebView2 iframe 打印、字体嵌入/中文可复制、长文/图片分页与链接须 Windows 真机验证；下一阶段评估隔离 WebView2 PrintToPdf 直接保存、输出授权及失败保护。未引入新依赖或修改现有版本。


## 第二阶段：WebView2 原生直接导出

复用已锁定的 webview2-com 0.39.1 / windows-core 0.62.2，新增 Rust 命令从主窗口接受固定 HTML 快照及枚举纸张/边距。独立隐藏 WebView 使用一次性自定义协议、请求标签及路径匹配、no-store、强制 CSP 响应头及禁脚本，限制导航和新窗口，不加载编辑器或外部资源；等待对应页面完成加载再调用 ICoreWebView2_7::PrintToPdf（环境6创建设置）。COM 仅在 WebView UI 线程使用，后台阻塞任务等待加载/打印回调（60/120s），应用内全局单任务，关闭隐藏窗口不触发编辑器恢复。保存对话框只允许新 .pdf，先在目标父目录独占暂存，再检查大小、PDF 文件头/EOF、sync 及 Windows 无覆盖发布；已有目标或失败保留原文件，不使用 COPY_ALLOWED。取消保存返回 None，真实成功返回路径。失败清理限于已确认的暂存文件/空目录，异常退出可能留有暂存内容。现阶段不提供覆盖已有 PDF，默认不打印 URL/页眉页脚，页码策略及最终排版待验证。CSP/隔离不等同于对任意恶意本地进程的防护。需要 Windows CI 及真实 WebView2 回调、中文复制、链接、页面加载、长文和离线人工验收。

参考：https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2_7 与 https://docs.rs/tauri/2.12.7/x86_64-pc-windows-msvc/tauri/webview/struct.PlatformWebview.html 。


## 第三阶段：稳定性与标准验收样本

上一阶段 Windows CI 47963766644 完整成功。主窗口关闭请求在原生 PDF busy 期间拒绝；预览提交绑定已完成加载的 generation，错误/取消独立反馈，重复点击与过期图片解码回归。PDF EOF 必须位于尾部（允许尾随空白/NUL）；失败/超时保留独占暂存，不主动删除可能仍由 WebView 写入或被替换的文件，成功仅尝试移除空暂存目录。按纸张实际高度与边距计算图片最大高度，增加中文字体回退与长内容折行，默认不添加页眉/页脚；独立页码未实现。提供 5594 汉字长文、三张图片的离线生成脚本、两张长表、代码及18项真机验收清单。测试样本图片需在 Windows 运行脚本生成；本轮不宣称真实 PDF 效果已通过。

## 第三阶段补充：CI 失败修复

CI 47972104261 的 Rust 20 项全部通过，Node 新增三项失败：刷新时字符串替换只匹配带属性的 <html ...>，无属性测试输入未生成 generation，导致后续 load/取消/并发断言全部失败。改为 DOM documentElement.dataset 设置及清除 generation，保留原先竞态检查和断言，不跳过测试；新增有/无属性及导出移除标记回归。图片高度毫米值固定到一位小数。追加标准长文的 Lute 静态渲染回归（使用嵌入 1x1 PNG 模拟三张资源，不代替真实三种长宽比图片与分页验证）。等待新提交 CI。
