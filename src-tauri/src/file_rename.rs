//! First file-lifecycle slice: same-directory rename, without rewriting content
//! or moving managed image directories. All mutable paths are checked in Rust.
use std::{fs, io::Read, path::{Component, Path, PathBuf}};
use serde::{Deserialize, Serialize};
use tauri::State;
use crate::{decode_text, path_key, resolve_path, revision_of, WorkspaceState, MAX_FILE_BYTES};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RenameSource { root: String, id: String }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RenameRequest {
    root: String, id: String, name: String, revision: String,
    // Only a clean, currently open renderer document may authorize migration
    // of a registered identity. The disk revision must match that document.
    document_key: Option<String>,
    // None = same-directory rename; Some = existing directory relative to root.
    target_directory: Option<String>,
    // Include restored frontend identities even if not yet registered in Rust.
    #[serde(default)]
    open_keys: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RenamePreview { name: String, revision: String, key: String, registered: bool, requires_assets: bool, can_move: bool, requires_link_rewrite: bool }

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RenameResult {
    id: String, old_key: String, key: String, path: String, name: String, revision: String,
    moved: bool,
    root: Option<String>,
    directory: Option<String>,
}

pub(crate) fn redirected(info: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if info.file_attributes() & 0x400 != 0 { return true; }
    }
    info.file_type().is_symlink()
}

pub(crate) fn valid_name(name: &str) -> bool {
    let base = name.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
    let reserved = matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
        || ["COM", "LPT"].iter().any(|prefix| base.strip_prefix(*prefix)
            .map(|suffix| matches!(suffix, "1"|"2"|"3"|"4"|"5"|"6"|"7"|"8"|"9"|"¹"|"²"|"³")).unwrap_or(false));
    !name.is_empty() && name.trim() == name && !name.ends_with('.') && !reserved
        && !name.chars().any(|ch| ch.is_control() || "<>:\"/\\|?*".contains(ch))
        && !name.to_ascii_lowercase().ends_with(".assets")
        && name.encode_utf16().count() <= 255
}

pub(crate) fn lifecycle_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    valid_name(name) && lower != ".git" && !lower.starts_with(".sm-")
}

fn markdown(path: &Path) -> bool {
    path.extension().and_then(|ext| ext.to_str())
        .map(|ext| matches!(ext.to_ascii_lowercase().as_str(), "md"|"markdown"|"mdown"|"mkd")).unwrap_or(false)
}

fn asset_folder_exists(path: &Path) -> Result<bool, String> {
    if !markdown(path) { return Ok(false); }
    let stem = path.file_stem().and_then(|name| name.to_str()).ok_or("文档名称无效。")?;
    let assets = path.with_file_name(format!("{stem}.assets"));
    match fs::symlink_metadata(assets) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.to_string()),
        Ok(_) => Ok(true),
    }
}
fn reject_asset_folder(path: &Path) -> Result<(), String> {
    if asset_folder_exists(path)? { return Err("目标名称关联已有图片资源目录，不会覆盖。".into()); }
    Ok(())
}

pub(crate) fn source_path(state: &WorkspaceState, root: &str, id: &str) -> Result<PathBuf, String> {
    if id.is_empty() || id.contains('\\') || id.split('/').any(|segment| !lifecycle_name(segment))
        || Path::new(id).components().any(|part| !matches!(part, Component::Normal(_))) {
        return Err("文件路径无效，或位于受保护的资源目录内。".into());
    }
    let (root, _) = resolve_path(state, "", root)?;
    let mut path = root;
    let mut segments = id.split('/').peekable();
    while let Some(segment) = segments.next() {
        path.push(segment);
        let info = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        if redirected(&info) || (segments.peek().is_some() && !info.is_dir())
            || dunce::canonicalize(&path).map_err(|e|e.to_string())? != path {
            return Err("不允许操作链接、重定向或已变化的路径。".into());
        }
    }
    Ok(path)
}

// Deliberately conservative first move slice: Markdown without link/image/
// HTML/extension/escape syntax or path-like text; ordinary .txt only otherwise.
// This does not prove that other documents do not refer to the source.
pub(crate) fn simple_move_content(path: &Path, content: &str) -> bool {
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    (markdown(path) || ext == "txt") &&
        !content.contains(['[', ']', '<', '>', '/', '\\', '%', '&', ':', '(', ')', '\x60', '$', '@', '!']) &&
        !content.lines().any(|line| {
            let t = line.trim();
            t.starts_with("~~~") || t == "---" || t == "+++" || t.starts_with(":::")
        })
}

pub(crate) fn move_directory(state: &WorkspaceState, root: &str, id: &str) -> Result<(PathBuf, PathBuf), String> {
    if id.split('/').any(|s| {
        let lower = s.to_ascii_lowercase();
        lower == ".git" || lower.starts_with(".sm-")
    }) { return Err("不能移动到内部管理目录或备份目录。".into()); }
    let (canonical_root, _) = resolve_path(state, "", root)?;
    let directory = if id.is_empty() { canonical_root.clone() } else { source_path(state, root, id)? };
    let info = fs::symlink_metadata(&directory).map_err(|e| e.to_string())?;
    if !info.is_dir() || redirected(&info) || !directory.starts_with(&canonical_root) {
        return Err("目标必须是工作区内已存在的普通目录。".into());
    }
    Ok((canonical_root, directory))
}

fn preview(path: &Path) -> Result<RenamePreview, String> {
    let info = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !info.is_file() || redirected(&info) || info.permissions().readonly() || info.len() > MAX_FILE_BYTES {
        return Err("仅支持可写且不超过 20 MiB 的普通文本文件。".into());
    }
    let has_assets = asset_folder_exists(path)?;
    let mut bytes = Vec::new();
    fs::File::open(path).map_err(|e| e.to_string())?.take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_FILE_BYTES { return Err("文件超过大小限制。".into()); }
    let (content, _, _) = decode_text(&bytes)?;
    // Structured routing only; ordinary execution still refuses assets.
    let decoded = percent_encoding::percent_decode_str(&content).decode_utf8_lossy();
    let requires_assets = has_assets || (markdown(path) &&
        (content.to_ascii_lowercase().contains(".assets") || decoded.to_ascii_lowercase().contains(".assets")));
    Ok(RenamePreview {
        name: path.file_name().and_then(|name| name.to_str()).ok_or("文件名称无效。")?.into(),
        revision: revision_of(&bytes),
        key: path_key(path),
        registered: false, requires_assets,
        can_move: !requires_assets && simple_move_content(path, &content),
        requires_link_rewrite: markdown(path) && !requires_assets && !simple_move_content(path, &content),
    })
}

fn prepare(state: &WorkspaceState, request: RenameSource) -> Result<RenamePreview, String> {
    let _identity = state.file_identity.lock().map_err(|_| "文件状态不可用。")?;
    let path = source_path(state, &request.root, &request.id)?;
    let opened = state.opened_files.lock().map_err(|_| "文件状态不可用。")?;
    let mut result = preview(&path)?;
    result.registered = opened.contains_key(&result.key);
    Ok(result)
}

// Query existing directories only. A drive letter or string prefix is not a
// volume identity: a mounted volume may have a path inside another drive.
// Refuse ambiguous or inaccessible volume roots rather than copy/delete.
#[cfg(windows)]
fn volume_root(directory: &Path) -> Result<String, String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetVolumePathNameW;
    let info = fs::symlink_metadata(directory).map_err(|e| e.to_string())?;
    if !info.is_dir() || redirected(&info)
        || dunce::canonicalize(directory).map_err(|e| e.to_string())? != directory {
        return Err("无法确认安全的卷目录，拒绝移动。".into());
    }
    let input: Vec<u16> = directory.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut output = vec![0u16; 32768];
    if unsafe { GetVolumePathNameW(input.as_ptr(),output.as_mut_ptr(),output.len() as u32) } == 0 {
        return Err(format!("无法确认磁盘卷，拒绝移动：{}",std::io::Error::last_os_error()));
    }
    let end = output.iter().position(|&x| x==0).ok_or("磁盘卷路径无效。")?;
    if end == 0 { return Err("磁盘卷路径为空。".into()); }
    String::from_utf16(&output[..end]).map_err(|_| "磁盘卷路径编码无效。".into())
}

fn compare_volume_roots(from: &str, to: &str) -> Result<(), String> {
    if from.is_empty() || to.is_empty() || !from.eq_ignore_ascii_case(to) {
        return Err("当前不支持跨磁盘卷移动；原文件保留，请在同一工作区内选择同卷目录。".into());
    }
    Ok(())
}
#[cfg(windows)]
pub(crate) fn ensure_same_volume(from_directory: &Path, to_directory: &Path) -> Result<(), String> {
    compare_volume_roots(&volume_root(from_directory)?, &volume_root(to_directory)?)
}
// Non-Windows builds can exercise read-only planning; native execution
// remains explicitly Windows-only.
#[cfg(not(windows))]
pub(crate) fn ensure_same_volume(_from_directory: &Path, _to_directory: &Path) -> Result<(), String> { Ok(()) }

#[cfg(windows)]
pub(crate) fn rename_no_replace(from: &Path, to: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};
    let from: Vec<u16> = from.as_os_str().encode_wide().chain(Some(0)).collect();
    let to: Vec<u16> = to.as_os_str().encode_wide().chain(Some(0)).collect();
    // No REPLACE_EXISTING and no COPY_ALLOWED: never overwrite a racing
    // destination, and do not emulate a move by copying/deleting.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) } == 0 {
        let error = std::io::Error::last_os_error();
        // ERROR_NOT_SAME_DEVICE (17): the kernel is the final authority,
        // even if a mount changed since the read-only volume preflight.
        if error.raw_os_error() == Some(17) {
            return Err("系统拒绝跨磁盘卷移动；不会自动复制或删除源文件。".into());
        }
        return Err(error.to_string());
    }
    Ok(())
}

#[cfg(not(windows))]
pub(crate) fn rename_no_replace(_from: &Path, _to: &Path) -> Result<(), String> {
    Err("当前仅支持 Windows 原生文件重命名。".into())
}

fn execute(state: &WorkspaceState, request: RenameRequest) -> Result<RenameResult, String> {
    let _identity = state.file_identity.lock().map_err(|_| "文件状态不可用。")?;
    if !lifecycle_name(&request.name) { return Err("文件名无效或属于内部保留名称。".into()); }
    let source = source_path(state, &request.root, &request.id)?;
    let destination = request.target_directory.as_deref()
        .map(|id| move_directory(state, &request.root, id)).transpose()?;
    if destination.as_ref().is_some_and(|(_, directory)| Some(directory.as_path()) == source.parent()) {
        return Err("目标目录与原目录相同；如需改名请使用重命名。".into());
    }
    if destination.is_some() && source.file_name().and_then(|n| n.to_str()) != Some(request.name.as_str()) {
        return Err("移动操作保留原文件名。".into());
    }
    if let Some((_, directory)) = &destination {
        ensure_same_volume(source.parent().ok_or("源目录无效。")?,directory)?;
    }
    let target = if let Some((_, directory)) = &destination { directory.join(&request.name) }
        else { source.with_file_name(&request.name) };
    let extension = |path: &Path| path.extension().and_then(|value| value.to_str()).unwrap_or("").to_ascii_lowercase();
    if extension(&source) != extension(&target) { return Err("首版重命名必须保留原扩展名。".into()); }
    let source_key = path_key(&source);
    let target_key = path_key(&target);
    if source_key == target_key { return Err("请输入不同的文件名；暂不支持仅改变大小写。".into()); }
    let mut opened = state.opened_files.lock().map_err(|_| "文件状态不可用。")?;
    let registered = opened.get(&source_key).cloned();
    match (&registered, request.document_key.as_deref()) {
        (Some(file), Some(key)) if key == source_key.as_str() && file.path == source => {},
        (None, None) => {},
        _ => return Err("文件身份已变化，或源文件曾打开但当前不在标签页中；请重新打开文件后重试。".into()),
    }
    if opened.contains_key(&target_key) || request.open_keys.iter().any(|key| key == &target_key) {
        return Err("目标路径曾在本次会话登记，不能覆盖其文件身份。".into());
    }
    match fs::symlink_metadata(&target) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {},
        Err(e) => return Err(e.to_string()),
        Ok(_) => return Err("目标文件已存在，不会覆盖。".into()),
    }
    reject_asset_folder(&target)?;
    let current = preview(&source)?;
    if current.requires_assets { return Err("该文档需要图片迁移预览及确认，不能直接移动或重命名。".into()); }
    if destination.is_some() && !current.can_move {
        return Err("文档可能包含路径依赖或复杂语法，当前仅支持无路径依赖的 Markdown/TXT 跨目录移动。".into());
    }
    if current.revision != request.revision {
        return Err("原文件已被外部修改，请取消并重新打开重命名对话框。".into());
    }
    // Recheck the original path after reading its content; OS no-replace
    // protects the target even if another process creates it afterward.
    if source_path(state, &request.root, &request.id)? != source {
        return Err("文件路径已变化，请刷新目录。".into());
    }
    // Build the response before moving. After the OS succeeds, the only
    // state transition is an infallible map update; do not reread disk here.
    if let Some(id) = request.target_directory.as_deref() {
        let checked = move_directory(state, &request.root, id)?;
        if destination.as_ref() != Some(&checked) { return Err("目标目录已变化。".into()); }
        reject_asset_folder(&target)?;
    }
    let parent = request.target_directory.as_deref()
        .unwrap_or_else(|| request.id.rsplit_once('/').map(|(parent, _)| parent).unwrap_or(""));
    let id = if parent.is_empty() { request.name.clone() } else { format!("{parent}/{}", request.name) };
    let result = RenameResult {
        id, old_key: source_key.clone(), key: target_key.clone(),
        path: crate::path_string(&target), name: request.name, revision: request.revision,
        moved: destination.is_some(),
        root: destination.as_ref().map(|(root, _)| crate::path_string(root)),
        directory: destination.as_ref().map(|(_, directory)| crate::path_string(directory)),
    };
    let final_preview = preview(&source)?;
    if source_path(state, &request.root, &request.id)? != source || final_preview.revision != result.revision
        || final_preview.requires_assets || (destination.is_some() && !final_preview.can_move) {
        return Err("原文件或资源状态在提交前发生变化，请重新预检。".into());
    }
    reject_asset_folder(&target)?;
    ensure_same_volume(source.parent().ok_or("源目录无效。")?,target.parent().ok_or("目标目录无效。")?)?;
    rename_no_replace(&source, &target)?;
    if let Some(mut file) = registered {
        file.path = target;
        if let Some((root, _)) = destination { file.root = root; }
        opened.remove(&source_key);
        opened.insert(target_key, file);
    }
    Ok(result)
}

#[tauri::command]
pub(crate) fn prepare_file_rename(state: State<'_, WorkspaceState>, request: RenameSource) -> Result<RenamePreview, String> {
    prepare(&state, request)
}

#[tauri::command]
pub(crate) fn rename_file(state: State<'_, WorkspaceState>, request: RenameRequest) -> Result<RenameResult, String> {
    execute(&state, request)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{add_known_root, read_absolute};
    fn fixture() -> (WorkspaceState, PathBuf) {
        let root = std::env::temp_dir().join(format!("sm-rename-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let root = dunce::canonicalize(root).unwrap();
        let state = WorkspaceState::default();
        add_known_root(&state, &root).unwrap();
        (state, root)
    }
    fn source(root: &Path, id: &str) -> RenameSource {
        RenameSource { root: root.to_string_lossy().into_owned(), id: id.into() }
    }
    fn request(root: &Path, id: &str, name: &str, revision: &str) -> RenameRequest {
        RenameRequest { root: root.to_string_lossy().into_owned(), id: id.into(), name: name.into(), revision: revision.into(), document_key: None, target_directory: None, open_keys: Vec::new() }
    }
    #[test]
    fn different_or_unknown_volume_roots_are_refused() {
        assert!(compare_volume_roots("C:\\","c:\\").is_ok());
        assert!(compare_volume_roots("C:\\","D:\\").is_err());
        assert!(compare_volume_roots("C:\\","C:\\mount\\").is_err());
        assert!(compare_volume_roots("","").is_err());
    }
    #[cfg(windows)]
    #[test]
    fn native_volume_preflight_accepts_existing_same_volume_directories() {
        let (_state,root)=fixture();
        let child=root.join("中文");
        fs::create_dir(&child).unwrap();
        let child=dunce::canonicalize(&child).unwrap();
        assert!(ensure_same_volume(&root,&child).is_ok());
        assert!(ensure_same_volume(&root,&root.join("missing")).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn invalid_names_and_path_traversal_are_rejected() {
        for name in ["", ".", "..", "a/b.md", "a\\b.md", "a:stream.md", "CON.md", "COM¹.md", "a. ", "a.assets"] {
            assert!(!valid_name(name), "{name}");
        }
        assert!(valid_name("中文 笔记.md"));
        let (state, root) = fixture();
        assert!(prepare(&state, source(&root, "../a.md")).is_err());
        assert!(prepare(&state, source(&root, "a.assets/a.md")).is_err());
        fs::create_dir(root.join(".sm-migration-old.tmp")).unwrap();
        fs::write(root.join(".sm-migration-old.tmp/document.tmp"),"backup").unwrap();
        assert!(prepare(&state,source(&root,".sm-migration-old.tmp/document.tmp")).is_err());
        fs::write(root.join("a.md"),"source").unwrap();
        let revision=prepare(&state,source(&root,"a.md")).unwrap().revision;
        assert!(execute(&state,request(&root,"a.md",".sm-migration-new.md",&revision)).is_err());
        assert!(root.join("a.md").exists());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn registered_files_assets_stale_revision_and_conflicts_are_rejected() {
        let (state, root) = fixture();
        fs::write(root.join("a.md"), "原文").unwrap();
        let initial = prepare(&state, source(&root, "a.md")).unwrap();
        fs::write(root.join("b.md"), "保留").unwrap();
        assert!(execute(&state, request(&root, "a.md", "b.md", &initial.revision)).is_err());
        assert_eq!(fs::read_to_string(root.join("b.md")).unwrap(), "保留");
        assert!(execute(&state, request(&root, "a.md", "a.txt", &initial.revision)).is_err());
        fs::write(root.join("a.md"), "外部修改").unwrap();
        assert!(execute(&state, request(&root, "a.md", "c.md", &initial.revision)).is_err());
        fs::create_dir(root.join("a.assets")).unwrap();
        assert!(prepare(&state, source(&root, "a.md")).unwrap().requires_assets);
        assert!(execute(&state, request(&root, "a.md", "z.md", &initial.revision)).is_err());
        fs::remove_dir(root.join("a.assets")).unwrap();
        fs::write(root.join("a.md"), "![x](a%2Eassets/p.png)").unwrap();
        let asset_preview = prepare(&state, source(&root, "a.md")).unwrap();
        assert!(asset_preview.requires_assets);
        assert!(execute(&state, request(&root, "a.md", "z.md", &asset_preview.revision)).is_err());
        fs::write(root.join("a.md"), "安全文本").unwrap();
        let current = prepare(&state, source(&root, "a.md")).unwrap();
        let mut reserved = request(&root, "a.md", "reserved.md", &current.revision);
        reserved.open_keys.push(path_key(&root.join("reserved.md")));
        assert!(execute(&state, reserved).is_err());
        assert!(!root.join("reserved.md").exists());
        fs::create_dir(root.join("c.assets")).unwrap();
        assert!(execute(&state, request(&root, "a.md", "c.md", &current.revision)).is_err());
        read_absolute(&state, &root.join("a.md"), Some(&root), None).unwrap();
        assert!(prepare(&state, source(&root, "a.md")).unwrap().registered);
        assert!(execute(&state, request(&root, "a.md", "d.md", &current.revision)).is_err());
        assert_eq!(fs::read_to_string(root.join("a.md")).unwrap(), "安全文本");
        assert!(!root.join("c.md").exists());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn move_rejects_unsafe_destination_and_path_dependent_content() {
        let (state, root) = fixture();
        fs::create_dir(root.join("sub")).unwrap();
        fs::write(root.join("a.md"), "![x](pic.png)").unwrap();
        let p = prepare(&state, source(&root, "a.md")).unwrap();
        assert!(!p.can_move);
        let mut req = request(&root, "a.md", "a.md", &p.revision);
        req.target_directory = Some("sub".into());
        assert!(execute(&state, req).is_err());
        assert!(root.join("a.md").exists());
        fs::write(root.join("a.md"), "# Plain heading\r\n中文").unwrap();
        let p = prepare(&state, source(&root, "a.md")).unwrap();
        assert!(p.can_move);
        for target in ["../outside", "missing", ".", "sub/../sub", "a.md", ""] {
            let mut req = request(&root, "a.md", "a.md", &p.revision);
            req.target_directory = Some(target.into());
            assert!(execute(&state, req).is_err(), "{target}");
        }
        fs::write(root.join("sub/a.md"), "keep").unwrap();
        let mut req = request(&root, "a.md", "a.md", &p.revision);
        req.target_directory = Some("sub".into());
        assert!(execute(&state, req).is_err());
        assert_eq!(fs::read_to_string(root.join("sub/a.md")).unwrap(), "keep");
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn move_preserves_bytes_and_open_registration() {
        let (state, root) = fixture();
        fs::create_dir(root.join("中文")).unwrap();
        let bytes = b"\xef\xbb\xbf# title\r\n";
        fs::write(root.join("a.md"), bytes).unwrap();
        let file = read_absolute(&state, &root.join("a.md"), Some(&root), None).unwrap();
        let mut req = request(&root, "a.md", "a.md", &file.revision);
        req.document_key = Some(file.key.clone());
        req.target_directory = Some("中文".into());
        let result = execute(&state, req).unwrap();
        assert!(result.moved);
        assert_eq!(result.id, "中文/a.md");
        assert_eq!(fs::read(root.join("中文/a.md")).unwrap(), bytes);
        assert!(!root.join("a.md").exists());
        let opened = state.opened_files.lock().unwrap();
        assert!(!opened.contains_key(&file.key));
        assert_eq!(opened.get(&result.key).unwrap().root, root);
        drop(opened);
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn windows_rename_preserves_original_bytes_and_refuses_overwrite() {
        let (state, root) = fixture();
        let bytes = b"\xef\xbb\xbf# Title\r\n![x](images/a.png)\r\n";
        fs::write(root.join("a.md"), bytes).unwrap();
        let p = prepare(&state, source(&root, "a.md")).unwrap();
        assert_eq!(execute(&state, request(&root, "a.md", "中文 笔记.md", &p.revision)).unwrap().id, "中文 笔记.md");
        assert!(!root.join("a.md").exists());
        assert_eq!(fs::read(root.join("中文 笔记.md")).unwrap(), bytes);
        fs::write(root.join("target.md"), b"keep").unwrap();
        assert!(rename_no_replace(&root.join("中文 笔记.md"), &root.join("target.md")).is_err());
        assert_eq!(fs::read(root.join("target.md")).unwrap(), b"keep");
        assert_eq!(fs::read(root.join("中文 笔记.md")).unwrap(), bytes);
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn registered_identity_migrates_and_old_key_is_revoked() {
        let (state, root) = fixture();
        let old = root.join("a.md");
        let bytes = b"\xef\xbb\xbf# hello\r\n";
        fs::write(&old, bytes).unwrap();
        let file = read_absolute(&state, &old, Some(&root), Some("utf-8")).unwrap();
        let mut req = request(&root, "a.md", "b.md", &file.revision);
        req.document_key = Some(file.key.clone());
        let result = execute(&state, req).unwrap();
        assert_eq!(result.old_key, file.key);
        assert_eq!(result.revision, file.revision);
        {
            let opened = state.opened_files.lock().unwrap();
            assert!(!opened.contains_key(&file.key));
            let migrated = opened.get(&result.key).unwrap();
            assert_eq!(migrated.path, root.join("b.md"));
            assert_eq!(migrated.encoding, file.encoding);
            assert_eq!(migrated.bom, file.bom);
            assert_eq!(migrated.selected_encoding, file.selected_encoding);
        }
        assert!(!old.exists());
        assert_eq!(fs::read(root.join("b.md")).unwrap(), bytes);
        let reopened = read_absolute(&state, &root.join("b.md"), Some(&root), None).unwrap();
        assert_eq!(reopened.key, result.key);
        assert_eq!(reopened.revision, file.revision);
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn symlink_source_and_directory_are_rejected() {
        use std::os::unix::fs::symlink;
        let (state, root) = fixture();
        fs::write(root.join("a.md"), "hello").unwrap();
        symlink(root.join("a.md"), root.join("link.md")).unwrap();
        symlink(&root, root.join("alias")).unwrap();
        assert!(prepare(&state, source(&root, "link.md")).is_err());
        assert!(prepare(&state, source(&root, "alias/a.md")).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
