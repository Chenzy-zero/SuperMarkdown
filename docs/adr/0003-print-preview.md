# 打印/PDF 首阶段采用本地隔离打印预览

状态：实现候选，待 CI 和 Windows 真机验证（#12）。从 main 独立开发，不依赖 #17。

复用 #11 buildStandaloneHtml 的白名单静态 DOM、图片内联、资源限制及离线 CSS；不维护第二套 Markdown 解析，不使用外部浏览器、云转换或在线字体。Windows WebView2 支持打印对话框与 PrintToPdf，Tauri 文档建议 Windows 使用 window.print()，Rust WebviewWindow::print 在 wry 仅 macOS 支持（参考 https://learn.microsoft.com/en-us/microsoft-edge/webview2/how-to/print 与 https://docs.rs/tauri/latest/tauri/webview/struct.WebviewWindow.html）。

本阶段仅实现只读打印内容 iframe（sandbox allow-same-origin allow-modals，无脚本），从固定 HTML 快照切换 A4/Letter 和三档页边距；拦截预览导航、等待图片解码和字体就绪，显式按钮触发 iframe window.print()。原文档/保存基线/历史不变；取消预览释放快照。打印 CSS 针对标题、长代码、宽表、图片和重复表头，最终分页及页码仍由打印界面决定。仅打印界面选择 PDF 打印机/另存为 PDF，不能报告 PDF 保存成功、路径或取消状态，不宣称已实现原生直接 PDF 导出。实际 WebView2 iframe 打印、字体嵌入/中文可复制、长文/图片分页与链接须 Windows 真机验证；下一阶段评估隔离 WebView2 PrintToPdf 直接保存、输出授权及失败保护。未引入新依赖或修改现有版本。
