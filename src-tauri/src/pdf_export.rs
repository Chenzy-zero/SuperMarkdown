//! Windows PDF export: isolated script-disabled custom-protocol document,
//! validated staging file and revision-checked replacement.
use std::sync::{atomic::{AtomicBool, Ordering}, Mutex};
use serde::Deserialize;
use tauri::{AppHandle, Manager, Runtime, UriSchemeContext, http::{Request, Response}};
const MAX_HTML: usize = 64 * 1024 * 1024;
const PDF_CSP: &str = "sandbox; default-src 'none'; script-src 'none'; object-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; connect-src 'none'";
#[derive(Default)]
pub(crate) struct PdfState {
    busy: AtomicBool,
    document: Mutex<Option<PrintDocument>>,
}
impl PdfState {
    pub(crate) fn is_busy(&self) -> bool { self.busy.load(Ordering::Acquire) }
}
struct PrintDocument { label: String, path: String, html: Vec<u8>, served: bool }

pub(crate) fn document_response<R: Runtime>(ctx: UriSchemeContext<'_, R>, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let state = ctx.app_handle().state::<PdfState>();
    let mut body = None;
    if request.method() == tauri::http::Method::GET && request.uri().query().is_none() {
        if let Ok(mut job) = state.document.lock() {
            if let Some(job) = job.as_mut() {
                if job.label == ctx.webview_label() && job.path == request.uri().path() {
                    job.served = true;
                    body = Some(job.html.clone());
                }
            }
        }
    }
    let status = if body.is_some() { 200 } else { 404 };
    Response::builder().status(status)
        .header("Content-Type", "text/html; charset=utf-8")
        .header("Content-Security-Policy", PDF_CSP)
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(body.unwrap_or_default()).expect("fixed PDF response")
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PdfRequest {
    name: String, html: String, paper: String, margin: String,
    document_key: Option<String>,
}

fn dimensions(paper: &str, margin: &str) -> Result<(f64,f64,f64),String> {
    let (w,h) = match paper { "A4" => (210.0/25.4,297.0/25.4), "Letter" => (8.5,11.0),
        _ => return Err("纸张规格无效。".into()) };
    let m = match margin { "narrow" => 12.0, "normal" => 18.0, "wide" => 25.0,
        _ => return Err("页边距无效。".into()) };
    Ok((w,h,m/25.4))
}

#[tauri::command]
pub(crate) async fn export_pdf(app: AppHandle, window: tauri::WebviewWindow, request: PdfRequest) -> Result<Option<String>,String> {
    if window.label() != "main" { return Err("仅主编辑窗口可以发起 PDF 导出。".into()); }
    if request.html.len() > MAX_HTML || !request.html.starts_with("<!doctype html>\n") {
        return Err("打印快照无效或超过 64 MiB。".into());
    }
    let settings = dimensions(&request.paper,&request.margin)?;
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || native::export(&app,request,settings))
            .await.map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    { let _ = (app,request,settings); Err("直接 PDF 导出仅支持 Windows WebView2。".into()) }
}

#[cfg(windows)]
mod native {
    use super::*;
    use std::{fs,io::{Read,Seek,SeekFrom},os::windows::ffi::OsStrExt,path::{Path,PathBuf},sync::mpsc,time::Duration};
    use tauri::{WebviewUrl,WebviewWindowBuilder,webview::{PageLoadEvent,NewWindowResponse}};
    use tauri_plugin_dialog::DialogExt;
    use webview2_com::{PrintToPdfCompletedHandler,Microsoft::Web::WebView2::Win32::{ICoreWebView2_7,ICoreWebView2Environment6}};
    use windows_core::{Interface,PCWSTR};
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW,MOVEFILE_WRITE_THROUGH,MOVEFILE_REPLACE_EXISTING};
    use uuid::Uuid;
    const MAX_PDF: u64 = 256*1024*1024;

    struct Busy<'a>(&'a PdfState);
    impl Drop for Busy<'_> {
        fn drop(&mut self) {
            if let Ok(mut doc) = self.0.document.lock() { *doc = None; }
            self.0.busy.store(false,Ordering::Release);
        }
    }
    fn redirected(info: &fs::Metadata) -> bool {
        use std::os::windows::fs::MetadataExt;
        info.file_type().is_symlink() || info.file_attributes() & 0x400 != 0
    }
    fn absent(path: &Path) -> Result<(),String> {
        match fs::symlink_metadata(path) {
            Err(e) if e.kind()==std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.to_string()),
            Ok(_) => Err("PDF 暂存路径已被占用。".into()),
        }
    }
    fn directory(path: &Path) -> Result<(),String> {
        let info=fs::symlink_metadata(path).map_err(|e|e.to_string())?;
        if !info.is_dir() || redirected(&info) || dunce::canonicalize(path).map_err(|e|e.to_string())? != path {
            return Err("PDF 输出目录不安全或已变化。".into());
        }
        Ok(())
    }
    fn target_path(path: &Path) -> Result<PathBuf,String> {
        if !path.extension().and_then(|s|s.to_str()).is_some_and(|s|s.eq_ignore_ascii_case("pdf")) {
            return Err("导出目标必须是 .pdf 文件。".into());
        }
        let parent=dunce::canonicalize(path.parent().ok_or("PDF 目录无效。")?).map_err(|e|e.to_string())?;
        directory(&parent)?;
        if parent.components().any(|part| {
            let s=part.as_os_str().to_string_lossy().to_ascii_lowercase();
            s==".git" || s.starts_with(".sm-")
        }) { return Err("不能导出到内部管理目录。".into()); }
        let name=path.file_name().and_then(|s|s.to_str()).ok_or("PDF 文件名无效。")?;
        if name.contains([':', '\\', '/']) || name.ends_with('.') || name.ends_with(' ') { return Err("PDF 文件名无效。".into()); }
        let target=parent.join(name);
        Ok(target)
    }

    fn target_revision(target: &Path, workspace: &crate::WorkspaceState) -> Result<Option<[u8; 32]>, String> {
        use sha2::{Digest, Sha256};
        let key = crate::path_key(target);
        if workspace.opened_files.lock().map_err(|_| "文件状态不可用。")?.values()
            .any(|file| crate::path_key(&file.path) == key) {
            return Err("无法覆盖已打开的源文件。".into());
        }
        let info = match fs::symlink_metadata(target) {
            Ok(info) => info,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.to_string()),
        };
        if !info.is_file() || redirected(&info) || info.permissions().readonly() {
            return Err("目标为只读文件、链接或目录。".into());
        }
        let mut file = fs::File::open(target).map_err(|e| e.to_string())?;
        let mut digest = Sha256::new();
        let mut buffer = [0u8; 32768];
        loop {
            let count = file.read(&mut buffer).map_err(|e| e.to_string())?;
            if count == 0 { break; }
            digest.update(&buffer[..count]);
        }
        Ok(Some(digest.finalize().into()))
    }

    fn publish(stage: &Path, target: &Path, workspace: &crate::WorkspaceState,
               expected: Option<[u8; 32]>) -> Result<(),String> {
        directory(target.parent().ok_or("PDF 目标目录无效。")?)?;
        directory(stage.parent().ok_or("PDF 暂存目录无效。")?)?;
        let info=fs::symlink_metadata(stage).map_err(|e|e.to_string())?;
        if !info.is_file() || redirected(&info) || info.len()<10 || info.len()>MAX_PDF {
            return Err("PDF 暂存结果无效或超过 256 MiB。".into());
        }
        let mut file=fs::OpenOptions::new().read(true).write(true).open(stage).map_err(|e|e.to_string())?;
        let mut head=[0;5];
        file.read_exact(&mut head).map_err(|e|e.to_string())?;
        let len=file.metadata().map_err(|e|e.to_string())?.len();
        if len<10 || len>MAX_PDF || &head!=b"%PDF-" { return Err("PDF 文件头无效。".into()); }
        file.seek(SeekFrom::End(-(len.min(1024) as i64))).map_err(|e|e.to_string())?;
        let mut tail=Vec::new();file.read_to_end(&mut tail).map_err(|e|e.to_string())?;
        if !tail.iter().copied().rev().skip_while(|b| b.is_ascii_whitespace() || *b == 0)
            .take(5).eq(b"%%EOF".iter().copied().rev()) {
            return Err("PDF 文件未完整结束。".into());
        }
        file.sync_all().map_err(|e|e.to_string())?;drop(file);
        let from:Vec<u16>=stage.as_os_str().encode_wide().chain(Some(0)).collect();
        let to:Vec<u16>=target.as_os_str().encode_wide().chain(Some(0)).collect();
        if target_revision(target, workspace)? != expected {
            return Err("生成 PDF 期间目标已变化，请重新导出。".into());
        }
        let flags = if expected.is_some() {
            MOVEFILE_WRITE_THROUGH | MOVEFILE_REPLACE_EXISTING
        } else {
            MOVEFILE_WRITE_THROUGH
        };
        if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), flags) } == 0 {
            return Err(format!("写入失败，请检查文件占用或权限。{}", std::io::Error::last_os_error()));
        }
        Ok(())
    }
    fn expected_url(url: &url::Url, path: &str) -> bool {
        url.path()==path && url.query().is_none() && url.fragment().is_none()
            && ((url.scheme()=="smpdf" && url.host_str()==Some("localhost"))
            || (url.scheme()=="http" && url.host_str()==Some("smpdf.localhost")))
    }

    pub(super) fn export(app: &AppHandle, request: PdfRequest, settings:(f64,f64,f64)) -> Result<Option<String>,String> {
        let state=app.state::<PdfState>();
        if state.busy.compare_exchange(false,true,Ordering::AcqRel,Ordering::Acquire).is_err() {
            return Err("已有 PDF 导出任务，请先完成。".into());
        }
        let _busy=Busy(&state);
        let name=Path::new(&request.name).file_stem().and_then(|s|s.to_str()).unwrap_or("导出文档");
        let workspace = app.state::<crate::WorkspaceState>();
        let mut dialog = app.dialog().file().set_title("导出 PDF")
            .add_filter("PDF", &["pdf"]).set_file_name(format!("{name}.pdf"));
        if let Some(dir) = crate::html_export::export_directory(&workspace, request.document_key.as_deref()) {
            dialog = dialog.set_directory(dir);
        }
        let Some(selected) = dialog.blocking_save_file() else { return Ok(None); };
        let path = selected.into_path().map_err(|e| e.to_string())?;
        let failure = |error: String| format!("无法导出 PDF 到 {}：{error}", path.display());
        let target = target_path(&path).map_err(failure)?;
        let expected = target_revision(&target, &workspace).map_err(failure)?;
        let stage_dir=target.parent().ok_or("PDF 目录无效。")?.join(format!(".sm-pdf-{}",Uuid::new_v4()));
        fs::create_dir(&stage_dir).map_err(|e| failure(e.to_string()))?;
        let stage=stage_dir.join("document.pdf");
        let result=render(app,&state,request.html,settings,&stage).and_then(|()|publish(&stage, &target, &workspace, expected));
        // On timeout/failure a late WebView callback may still own the file.
        // Never delete a possibly replaced staging file, even after success.
        // Successful publication consumed the file; only remove the empty dir.
        match result {
            Ok(()) => {
                if directory(&stage_dir).is_ok() { let _=fs::remove_dir(&stage_dir); }
                Ok(Some(crate::path_string(&target)))
            }
            Err(error) => Err(failure(error)),
        }
    }

    fn render(app:&AppHandle,state:&PdfState,html:String,settings:(f64,f64,f64),stage:&Path)->Result<(),String>{
        let token=Uuid::new_v4().to_string();
        let label=format!("pdf-{token}");
        let path=format!("/{token}");
        let url=url::Url::parse(&format!("smpdf://localhost{path}")).map_err(|e|e.to_string())?;
        *state.document.lock().map_err(|_|"PDF 状态不可用。")?=Some(PrintDocument{label:label.clone(),path:path.clone(),html:html.into_bytes(),served:false});
        let (loaded_tx,loaded_rx)=mpsc::channel();
        let navigation=path.clone();
        let load_path=path.clone();
        let window=WebviewWindowBuilder::new(app,&label,WebviewUrl::CustomProtocol(url))
            .visible(false).focused(false).skip_taskbar(true).disable_javascript()
            .inner_size(1000.0,1200.0)
            .on_navigation(move |u|expected_url(u,&navigation))
            .on_new_window(|_,_|NewWindowResponse::Deny)
            .on_download(|_,_|false)
            .on_page_load(move |_,payload|{
                if matches!(payload.event(),PageLoadEvent::Finished)&&expected_url(payload.url(),&load_path){let _=loaded_tx.send(());}
            }).build().map_err(|e|e.to_string())?;
        let result=(||{
            loaded_rx.recv_timeout(Duration::from_secs(60)).map_err(|_|"PDF 页面加载超时。")?;
            if !state.document.lock().map_err(|_|"PDF 状态不可用。")?.as_ref().is_some_and(|d|d.label==label&&d.served) {
                return Err("PDF 页面未加载正确的快照。".into());
            }
            directory(stage.parent().ok_or("PDF 暂存目录无效。")?)?;
            absent(stage)?;
            let (tx,rx)=mpsc::channel::<Result<(),String>>();
            let wide:Vec<u16>=stage.as_os_str().encode_wide().chain(Some(0)).collect();
            window.with_webview(move |platform|{
                let callback_tx=tx.clone();
                let started=(||->windows_core::Result<()>{
                    // COM interfaces remain on the WebView2 UI thread.
                    unsafe {
                        let core:ICoreWebView2_7=platform.controller().CoreWebView2()?.cast()?;
                        let env:ICoreWebView2Environment6=platform.environment().cast()?;
                        let print=env.CreatePrintSettings()?;
                        let (w,h,m)=settings;
                        print.SetPageWidth(w)?;print.SetPageHeight(h)?;
                        print.SetMarginTop(m)?;print.SetMarginBottom(m)?;
                        print.SetMarginLeft(m)?;print.SetMarginRight(m)?;
                        print.SetShouldPrintBackgrounds(true)?;
                        print.SetShouldPrintHeaderAndFooter(false)?;
                        let handler=PrintToPdfCompletedHandler::create(Box::new(move |error,success|{
                            let result=error.map_err(|e|e.to_string()).and_then(|()|if success{Ok(())}else{Err("WebView2 PDF 生成失败。".into())});
                            let _=callback_tx.send(result);Ok(())
                        }));
                        core.PrintToPdf(PCWSTR(wide.as_ptr()),&print,&handler)
                    }
                })();
                if let Err(e)=started{let _=tx.send(Err(format!("当前 WebView2 无法生成 PDF：{e}")));}
            }).map_err(|e|e.to_string())?;
            rx.recv_timeout(Duration::from_secs(120)).map_err(|_|"PDF 生成超时或打印窗口已关闭。")?
        })();
        // Never trigger the editor's close/recovery event on this hidden window.
        let destroyed=window.destroy().map_err(|e|e.to_string());
        result.and(destroyed)
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn publish_validates_pdf_and_replaces_only_the_selected_revision(){
            let workspace = crate::WorkspaceState::default();
            let root=std::env::temp_dir().join(format!("sm-pdf-test-{}",Uuid::new_v4()));
            fs::create_dir(&root).unwrap();let root=dunce::canonicalize(root).unwrap();
            let target=root.join("中文.pdf");let stage=root.join("temp.pdf");
            assert!(target_path(&root.join("源.md")).is_err());
            fs::write(&target,b"existing").unwrap();assert!(target_path(&target).is_ok());
            let expected = target_revision(&target, &workspace).unwrap();
            fs::write(&stage, b"bad").unwrap();
            assert!(publish(&stage, &target, &workspace, expected).is_err());
            assert_eq!(fs::read(&target).unwrap(), b"existing");
            fs::write(&stage,b"%PDF-1.7\n%%EOF\n").unwrap();
            assert!(publish(&stage, &target, &workspace, None).is_err());assert_eq!(fs::read(&target).unwrap(),b"existing");
            fs::write(&target, b"changed").unwrap();
            assert!(publish(&stage, &target, &workspace, expected).is_err());
            assert_eq!(fs::read(&target).unwrap(), b"changed");
            let current = target_revision(&target, &workspace).unwrap();
            publish(&stage, &target, &workspace, current).unwrap();
            assert_eq!(fs::read(&target).unwrap(), b"%PDF-1.7\n%%EOF\n");
            fs::remove_file(&target).unwrap();fs::write(&stage,b"bad").unwrap();
            assert!(publish(&stage, &target, &workspace, None).is_err());assert!(!target.exists());
            fs::write(&stage,b"%PDF-1.7\n%%EOF\ntrailing").unwrap();
            assert!(publish(&stage, &target, &workspace, None).is_err());assert!(!target.exists());
            fs::write(&stage,b"%PDF-1.7\n%%EOF\n").unwrap();
            assert!(publish(&stage, &target, &workspace, None).is_ok());assert!(!stage.exists());
            assert_eq!(fs::read(&target).unwrap(),b"%PDF-1.7\n%%EOF\n");
            fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn navigation_is_bound_to_unique_document(){
            let url=|s|url::Url::parse(s).unwrap();
            assert!(expected_url(&url("http://smpdf.localhost/token"),"/token"));
            assert!(expected_url(&url("smpdf://localhost/token"),"/token"));
            for s in ["https://example.com/token","http://smpdf.localhost/other","http://smpdf.localhost/token?x=1"] {
                assert!(!expected_url(&url(s),"/token"));
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn print_settings_allow_only_known_sizes_and_margins(){
        assert_eq!(dimensions("Letter","normal").unwrap(),(8.5,11.0,18.0/25.4));
        assert!(dimensions("A4","narrow").is_ok());
        assert!(dimensions("invalid","normal").is_err());
        assert!(dimensions("A4","unknown").is_err());
    }
}
