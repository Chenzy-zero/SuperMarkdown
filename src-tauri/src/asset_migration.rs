//! Copy-first migration, intentionally not destructive rename.
//! Only standalone app-generated image lines in an unambiguous source subset
//! can be rewritten. All other content is retained byte-for-byte on roundtrip.
use std::{collections::BTreeSet, fs::{self, File, OpenOptions}, io::{Read, Write}, path::{Path, PathBuf}};
use percent_encoding::{percent_decode_str, utf8_percent_encode};
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;
use crate::{decode_encoding, encode_text, path_key, revision_of, WorkspaceState, MAX_FILE_BYTES};
use crate::file_rename::{redirected, rename_no_replace, valid_name};
use crate::image_assets::{detect_image, managed_filename, MAX_IMAGE_BYTES, SEGMENT_ESCAPES};

const MAX_IMAGES: usize = 128;
const MAX_TOTAL: usize = 32 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MigrationRequest {
    document_key: String,
    revision: String,
    name: String,
    #[serde(default)]
    open_keys: Vec<String>,
    plan_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MigrationPreview {
    name: String,
    folder: String,
    images: usize,
    references: usize,
    bytes: usize,
    plan_id: String,
}

struct Plan {
    source: PathBuf,
    source_folder: PathBuf,
    target: PathBuf,
    target_folder: PathBuf,
    bytes: Vec<u8>,
    images: Vec<(String, Vec<u8>)>,
    preview: MigrationPreview,
}

fn safe_existing(path: &Path, directory: bool) -> Result<(), String> {
    let info = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if redirected(&info) || (if directory { !info.is_dir() } else { !info.is_file() })
        || dunce::canonicalize(path).map_err(|e| e.to_string())? != path {
        return Err("文件或目录路径不安全，拒绝迁移。".into());
    }
    Ok(())
}
fn absent(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
        Ok(_) => Err(format!("目标已存在，不会覆盖：{}", path.display())),
    }
}
fn bounded_read(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    safe_existing(path, false)?;
    let mut bytes = Vec::new();
    File::open(path).map_err(|e| e.to_string())?.take(limit as u64 + 1)
        .read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() > limit { return Err("文件超过迁移大小限制。".into()); }
    Ok(bytes)
}
fn folder_name(path: &Path) -> Result<String, String> {
    let stem = path.file_stem().and_then(|s| s.to_str()).ok_or("文档名称无效。")?;
    Ok(format!("{stem}.assets"))
}
fn encoded_folder(folder: &str) -> String {
    utf8_percent_encode(folder, SEGMENT_ESCAPES).to_string()
}

fn rewrite(content: &str, old: &str, new: &str) -> Result<(String, BTreeSet<String>, usize), String> {
    // Refuse contexts which can turn a standalone line into literal text
    // (fences, multiline inline code, HTML blocks, entities, YAML front matter).
    // This is intentionally a small supported subset, not a Markdown parser.
    if content.contains(['\x60', '<', '>', '&', ' || content.lines().any(|line| {
        let t = line.trim();
        t.starts_with("~~~") || t == "---" || t == "+++" || t.starts_with(":::")
    }) {
        return Err("文档含复杂语法，当前不安全自动改写；请手动迁移。".into());
    }
    let old_prefix = format!("![图片]({}/", encoded_folder(old));
    let new_prefix = format!("![图片]({}/", encoded_folder(new));
    let mut result = String::with_capacity(content.len());
    let mut names = BTreeSet::new();
    let mut references = 0;
    for segment in content.split_inclusive('\n') {
        let (line, ending) = if let Some(s) = segment.strip_suffix("\r\n") { (s, "\r\n") }
            else if let Some(s) = segment.strip_suffix('\n') { (s, "\n") } else { (segment, "") };
        let decoded = percent_decode_str(line).decode_utf8_lossy();
        if line.contains('\r') { return Err("不支持单独 CR 换行。".into()); }
        if let Some(name) = line.strip_prefix(&old_prefix).and_then(|s| s.strip_suffix(')')) {
            if managed_filename(name).is_none() { return Err("图片引用不是标准托管路径。".into()); }
            names.insert(name.to_string());
            references += 1;
            if names.len() > MAX_IMAGES || references > 256 { return Err("图片迁移超出数量限制。".into()); }
            result.push_str(&new_prefix); result.push_str(name); result.push(')');
        } else {
            if decoded.to_ascii_lowercase().contains(".assets") || line.to_ascii_lowercase().contains(".assets") {
                return Err("存在非标准托管图片引用或资源路径文字，拒绝自动改写。".into());
            }
            result.push_str(line);
        }
        result.push_str(ending);
    }
    if names.is_empty() { return Err("未找到可安全迁移的标准插图引用。".into()); }
    Ok((result, names, references))
}

fn plan(state: &WorkspaceState, request: &MigrationRequest) -> Result<Plan, String> {
    if !valid_name(&request.name) { return Err("目标文件名无效。".into()); }
    let opened = state.opened_files.lock().map_err(|_| "文档状态不可用。")?;
    let doc = opened.get(&request.document_key).cloned().ok_or("请先打开已保存 Markdown。")?;
    let source = doc.path.clone();
    safe_existing(&source, false)?;
    let parent = source.parent().ok_or("文档目录无效。")?;
    safe_existing(parent, true)?;
    let ext = source.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    if !matches!(ext.as_str(), "md" | "markdown" | "mdown" | "mkd") {
        return Err("仅支持 Markdown 文件。".into());
    }
    let target = parent.join(&request.name);
    if target.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase() != ext {
        return Err("请保留 Markdown 原扩展名。".into());
    }
    let target_key = path_key(&target);
    if opened.contains_key(&target_key) || request.open_keys.contains(&target_key) {
        return Err("目标文件身份已在本次会话使用。".into());
    }
    drop(opened);
    absent(&target)?;
    let old = folder_name(&source)?;
    let new = folder_name(&target)?;
    if old.to_lowercase() == new.to_lowercase() || new.contains(['&', '\x60', '~']) {
        return Err("目标资源目录名与原目录冲突或不适合自动迁移。".into());
    }
    let source_folder = parent.join(&old);
    let target_folder = parent.join(&new);
    safe_existing(&source_folder, true)?;
    absent(&target_folder)?;
    let original = bounded_read(&source, MAX_FILE_BYTES as usize)?;
    if revision_of(&original) != request.revision { return Err("磁盘文档已变化，请重新载入。".into()); }
    let (content, bom) = decode_encoding(&original, &doc.encoding)?;
    if encode_text(&content, &doc.encoding, bom)? != original {
        return Err("原编码无法无损往返，拒绝迁移。".into());
    }
    let (rewritten, names, references) = rewrite(&content, &old, &new)?;
    let bytes = encode_text(&rewritten, &doc.encoding, bom)?;
    if bytes.len() > MAX_FILE_BYTES as usize { return Err("新文档超过大小限制。".into()); }
    let mut images = Vec::new();
    let mut total = 0;
    for name in names {
        let ext = managed_filename(&name).ok_or("图片名称无效。")?;
        safe_existing(&source_folder, true)?;
        let data = bounded_read(&source_folder.join(&name), MAX_IMAGE_BYTES)?;
        if detect_image(&data).map(|(kind, _)| kind) != Some(ext) {
            return Err(format!("图片格式头异常：{name}"));
        }
        total += data.len();
        if total > MAX_TOTAL { return Err("图片总量超过 32 MiB。".into()); }
        images.push((name, data));
    }
    // Plan ID binds exact source/target, rewritten bytes, and every resource
    // byte digest. Confirmation recomputes the plan under the identity lock.
    let fingerprint = serde_json::json!({
        "source": crate::path_string(&source), "target": crate::path_string(&target),
        "revision": request.revision, "newRevision": revision_of(&bytes),
        "images": images.iter().map(|(n,b)| (n, revision_of(b))).collect::<Vec<_>>(),
    });
    let preview = MigrationPreview { name: request.name.clone(), folder: new, images: images.len(),
        references, bytes: total, plan_id: revision_of(fingerprint.to_string().as_bytes()) };
    Ok(Plan { source, source_folder, target, target_folder, bytes, images, preview })
}
fn write_new(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path).map_err(|e| e.to_string())?;
    file.write_all(bytes).map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())
}

fn execute(state: &WorkspaceState, request: MigrationRequest) -> Result<String, String> {
    let _identity = state.file_identity.lock().map_err(|_| "文件状态不可用。")?;
    let p = plan(state, &request)?;
    if request.plan_id.as_deref() != Some(p.preview.plan_id.as_str()) {
        return Err("迁移计划已变化，请重新预览并确认。".into());
    }
    if !cfg!(windows) { return Err("仅支持 Windows 原生无覆盖发布。".into()); }
    let parent = p.source.parent().ok_or("文档目录无效。")?;
    let staging = parent.join(format!(".sm-migration-{}.tmp", Uuid::new_v4()));
    fs::create_dir(&staging).map_err(|e| e.to_string())?;
    // Do not recursively delete anything on failure: preserve staging for
    // inspection, never risk deleting a directory replaced by another process.
    let result = (|| -> Result<String, String> {
        safe_existing(&staging, true)?;
        let staged_assets = staging.join("images");
        fs::create_dir(&staged_assets).map_err(|e| e.to_string())?;
        for (name, bytes) in &p.images {
            safe_existing(&staged_assets, true)?;
            write_new(&staged_assets.join(name), bytes)?;
        }
        safe_existing(&staging, true)?;
        let staged_doc = staging.join("document.tmp");
        write_new(&staged_doc, &p.bytes)?;
        // Recheck after staging, including resource content changes.
        safe_existing(&p.source_folder, true)?;
        let current = plan(state, &request)?;
        if current.preview.plan_id != p.preview.plan_id {
            return Err("原文档或图片在迁移期间变化，取消发布。".into());
        }
        safe_existing(&staged_assets, true)?;
        safe_existing(&staged_doc, false)?;
        // Recheck staged bytes as well, before exposing the new paths.
        if bounded_read(&staged_doc, MAX_FILE_BYTES as usize)? != p.bytes {
            return Err("暂存文档已变化，取消发布。".into());
        }
        for (name, bytes) in &p.images {
            if bounded_read(&staged_assets.join(name), MAX_IMAGE_BYTES)?.as_slice() != bytes.as_slice() {
                return Err("暂存图片已变化，取消发布。".into());
            }
        }
        // Publish images first, then document. If the second publication
        // fails, keep the copied resources; original is never altered.
        rename_no_replace(&staged_assets, &p.target_folder)?;
        rename_no_replace(&staged_doc, &p.target).map_err(|e| format!(
            "新图片目录已发布，但新文档发布失败：{e}。原文档和原资源仍保留；请检查 {}。",
            p.target_folder.display()))?;
        // A successful operation may leave an empty staging directory if it
        // is occupied; never roll back by deleting user-visible output.
        let _ = fs::remove_dir(&staging);
        Ok(crate::path_string(&p.target))
    })();
    result.map_err(|e| format!("{e} 原文档未被修改；若有暂存内容，请检查 {}。", staging.display()))
}

#[tauri::command]
pub(crate) fn preview_asset_migration(state: State<'_, WorkspaceState>, request: MigrationRequest) -> Result<MigrationPreview, String> {
    let _identity = state.file_identity.lock().map_err(|_| "文件状态不可用。")?;
    Ok(plan(&state, &request)?.preview)
}
#[tauri::command]
pub(crate) fn copy_asset_migration(state: State<'_, WorkspaceState>, request: MigrationRequest) -> Result<String, String> {
    execute(&state, request)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::read_absolute;
    const IMAGE: &str = "12345678-1234-4234-8234-123456789abc.png";
    #[test]
    fn rewrite_only_standard_lines_and_preserve_crlf() {
        let original = format!("# 中文\r\n\r\n![图片](a.assets/{IMAGE})\r\n正文\r\n![图片](a.assets/{IMAGE})");
        let (out, names, count) = rewrite(&original, "a.assets", "新 名.assets").unwrap();
        assert_eq!(out, original.replace("a.assets", &encoded_folder("新 名.assets")));
        assert_eq!(names.len(), 1); assert_eq!(count, 2);
        assert!(rewrite(&format!("![other](a.assets/{IMAGE})"), "a.assets", "b.assets").is_err());
        assert!(rewrite(&format!("\x60\x60\x60md\n![图片](a.assets/{IMAGE})\n\x60\x60\x60"), "a.assets", "b.assets").is_err());
        assert!(rewrite(&format!("[x](a%2Eassets/{IMAGE})\n![图片](a.assets/{IMAGE})"), "a.assets", "b.assets").is_err());
    }
    fn fixture() -> (WorkspaceState, PathBuf, MigrationRequest) {
        let root = std::env::temp_dir().join(format!("sm-migration-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let root = dunce::canonicalize(root).unwrap();
        fs::create_dir(root.join("a.assets")).unwrap();
        fs::write(root.join("a.assets").join(IMAGE), b"\x89PNG\r\n\x1a\nsample").unwrap();
        fs::write(root.join("a.md"), format!("\u{feff}# 中文\r\n\r\n![图片](a.assets/{IMAGE})\r\n")).unwrap();
        let state = WorkspaceState::default();
        let file = read_absolute(&state, &root.join("a.md"), Some(&root), Some("utf-8")).unwrap();
        let request = MigrationRequest { document_key: file.key, revision: file.revision, name: "新 名.md".into(), open_keys: vec![], plan_id: None };
        (state, root, request)
    }
    #[test]
    fn plan_is_read_only_and_changes_when_image_changes() {
        let (state, root, request) = fixture();
        let first = plan(&state, &request).unwrap();
        assert_eq!(first.preview.images, 1);
        assert!(!first.target.exists()); assert!(!first.target_folder.exists());
        fs::write(root.join("a.assets").join(IMAGE), b"\x89PNG\r\n\x1a\nchanged").unwrap();
        assert_ne!(plan(&state, &request).unwrap().preview.plan_id, first.preview.plan_id);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn missing_assets_target_conflicts_and_stale_document_are_rejected() {
        let (state, root, request) = fixture();
        fs::create_dir(root.join("新 名.assets")).unwrap();
        assert!(plan(&state, &request).is_err());
        fs::remove_dir(root.join("新 名.assets")).unwrap();
        fs::remove_file(root.join("a.assets").join(IMAGE)).unwrap();
        assert!(plan(&state, &request).is_err());
        fs::write(root.join("a.md"), "changed").unwrap();
        assert!(plan(&state, &request).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn stale_confirmation_never_creates_outputs() {
        let (state, root, mut request) = fixture();
        request.plan_id = Some(plan(&state, &request).unwrap().preview.plan_id);
        fs::write(root.join("a.assets").join(IMAGE), b"\x89PNG\r\n\x1a\nchanged").unwrap();
        assert!(execute(&state, request).is_err());
        assert!(!root.join("新 名.md").exists());
        assert!(!root.join("新 名.assets").exists());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn copy_preserves_source_and_publishes_new_document_and_resource() {
        let (state, root, mut request) = fixture();
        let original = fs::read(root.join("a.md")).unwrap();
        let p = plan(&state, &request).unwrap();
        request.plan_id = Some(p.preview.plan_id);
        execute(&state, request).unwrap();
        assert_eq!(fs::read(root.join("a.md")).unwrap(), original);
        assert_eq!(fs::read(root.join("新 名.md")).unwrap(), p.bytes);
        assert_eq!(fs::read(root.join("新 名.assets").join(IMAGE)).unwrap(), fs::read(root.join("a.assets").join(IMAGE)).unwrap());
        assert!(root.join("a.assets").exists());
        fs::remove_dir_all(root).unwrap();
    }
}
, '\\']) || content.lines().any(|line| {
        let t = line.trim_start();
        t.starts_with("~~~") || t == "---" || t == "+++" || t.starts_with(":::")
    }) {
        return Err("文档含复杂语法，当前不安全自动改写；请手动迁移。".into());
    }
    let old_prefix = format!("![图片]({}/", encoded_folder(old));
    let new_prefix = format!("![图片]({}/", encoded_folder(new));
    let mut result = String::with_capacity(content.len());
    let mut names = BTreeSet::new();
    let mut references = 0;
    for segment in content.split_inclusive('\n') {
        let (line, ending) = if let Some(s) = segment.strip_suffix("\r\n") { (s, "\r\n") }
            else if let Some(s) = segment.strip_suffix('\n') { (s, "\n") } else { (segment, "") };
        let decoded = percent_decode_str(line).decode_utf8_lossy();
        if line.contains('\r') { return Err("不支持单独 CR 换行。".into()); }
        if let Some(name) = line.strip_prefix(&old_prefix).and_then(|s| s.strip_suffix(')')) {
            if managed_filename(name).is_none() { return Err("图片引用不是标准托管路径。".into()); }
            names.insert(name.to_string());
            references += 1;
            if names.len() > MAX_IMAGES || references > 256 { return Err("图片迁移超出数量限制。".into()); }
            result.push_str(&new_prefix); result.push_str(name); result.push(')');
        } else {
            if decoded.to_ascii_lowercase().contains(".assets") || line.to_ascii_lowercase().contains(".assets") {
                return Err("存在非标准托管图片引用或资源路径文字，拒绝自动改写。".into());
            }
            result.push_str(line);
        }
        result.push_str(ending);
    }
    if names.is_empty() { return Err("未找到可安全迁移的标准插图引用。".into()); }
    Ok((result, names, references))
}

fn plan(state: &WorkspaceState, request: &MigrationRequest) -> Result<Plan, String> {
    if !valid_name(&request.name) { return Err("目标文件名无效。".into()); }
    let opened = state.opened_files.lock().map_err(|_| "文档状态不可用。")?;
    let doc = opened.get(&request.document_key).cloned().ok_or("请先打开已保存 Markdown。")?;
    let source = doc.path.clone();
    safe_existing(&source, false)?;
    let parent = source.parent().ok_or("文档目录无效。")?;
    safe_existing(parent, true)?;
    let ext = source.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    if !matches!(ext.as_str(), "md" | "markdown" | "mdown" | "mkd") {
        return Err("仅支持 Markdown 文件。".into());
    }
    let target = parent.join(&request.name);
    if target.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase() != ext {
        return Err("请保留 Markdown 原扩展名。".into());
    }
    let target_key = path_key(&target);
    if opened.contains_key(&target_key) || request.open_keys.contains(&target_key) {
        return Err("目标文件身份已在本次会话使用。".into());
    }
    drop(opened);
    absent(&target)?;
    let old = folder_name(&source)?;
    let new = folder_name(&target)?;
    if old.to_lowercase() == new.to_lowercase() || new.contains(['&', '\x60', '~']) {
        return Err("目标资源目录名与原目录冲突或不适合自动迁移。".into());
    }
    let source_folder = parent.join(&old);
    let target_folder = parent.join(&new);
    safe_existing(&source_folder, true)?;
    absent(&target_folder)?;
    let original = bounded_read(&source, MAX_FILE_BYTES as usize)?;
    if revision_of(&original) != request.revision { return Err("磁盘文档已变化，请重新载入。".into()); }
    let (content, bom) = decode_encoding(&original, &doc.encoding)?;
    if encode_text(&content, &doc.encoding, bom)? != original {
        return Err("原编码无法无损往返，拒绝迁移。".into());
    }
    let (rewritten, names, references) = rewrite(&content, &old, &new)?;
    let bytes = encode_text(&rewritten, &doc.encoding, bom)?;
    if bytes.len() > MAX_FILE_BYTES as usize { return Err("新文档超过大小限制。".into()); }
    let mut images = Vec::new();
    let mut total = 0;
    for name in names {
        let ext = managed_filename(&name).ok_or("图片名称无效。")?;
        safe_existing(&source_folder, true)?;
        let data = bounded_read(&source_folder.join(&name), MAX_IMAGE_BYTES)?;
        if detect_image(&data).map(|(kind, _)| kind) != Some(ext) {
            return Err(format!("图片格式头异常：{name}"));
        }
        total += data.len();
        if total > MAX_TOTAL { return Err("图片总量超过 32 MiB。".into()); }
        images.push((name, data));
    }
    // Plan ID binds exact source/target, rewritten bytes, and every resource
    // byte digest. Confirmation recomputes the plan under the identity lock.
    let fingerprint = serde_json::json!({
        "source": crate::path_string(&source), "target": crate::path_string(&target),
        "revision": request.revision, "newRevision": revision_of(&bytes),
        "images": images.iter().map(|(n,b)| (n, revision_of(b))).collect::<Vec<_>>(),
    });
    let preview = MigrationPreview { name: request.name.clone(), folder: new, images: images.len(),
        references, bytes: total, plan_id: revision_of(fingerprint.to_string().as_bytes()) };
    Ok(Plan { source, source_folder, target, target_folder, bytes, images, preview })
}
fn write_new(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path).map_err(|e| e.to_string())?;
    file.write_all(bytes).map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())
}

fn execute(state: &WorkspaceState, request: MigrationRequest) -> Result<String, String> {
    let _identity = state.file_identity.lock().map_err(|_| "文件状态不可用。")?;
    let p = plan(state, &request)?;
    if request.plan_id.as_deref() != Some(p.preview.plan_id.as_str()) {
        return Err("迁移计划已变化，请重新预览并确认。".into());
    }
    if !cfg!(windows) { return Err("仅支持 Windows 原生无覆盖发布。".into()); }
    let parent = p.source.parent().ok_or("文档目录无效。")?;
    let staging = parent.join(format!(".sm-migration-{}.tmp", Uuid::new_v4()));
    fs::create_dir(&staging).map_err(|e| e.to_string())?;
    // Do not recursively delete anything on failure: preserve staging for
    // inspection, never risk deleting a directory replaced by another process.
    let result = (|| -> Result<String, String> {
        let staged_assets = staging.join("images");
        fs::create_dir(&staged_assets).map_err(|e| e.to_string())?;
        for (name, bytes) in &p.images {
            safe_existing(&staged_assets, true)?;
            write_new(&staged_assets.join(name), bytes)?;
        }
        let staged_doc = staging.join("document.tmp");
        write_new(&staged_doc, &p.bytes)?;
        // Recheck after staging, including resource content changes.
        safe_existing(&p.source_folder, true)?;
        let current = plan(state, &request)?;
        if current.preview.plan_id != p.preview.plan_id {
            return Err("原文档或图片在迁移期间变化，取消发布。".into());
        }
        safe_existing(&staged_assets, true)?;
        safe_existing(&staged_doc, false)?;
        // Publish images first, then document. If the second publication
        // fails, keep the copied resources; original is never altered.
        rename_no_replace(&staged_assets, &p.target_folder)?;
        rename_no_replace(&staged_doc, &p.target).map_err(|e| format!(
            "新图片目录已发布，但新文档发布失败：{e}。原文档和原资源仍保留；请检查 {}。",
            p.target_folder.display()))?;
        // A successful operation may leave an empty staging directory if it
        // is occupied; never roll back by deleting user-visible output.
        let _ = fs::remove_dir(&staging);
        Ok(crate::path_string(&p.target))
    })();
    result.map_err(|e| format!("{e} 原文档未被修改；若有暂存内容，请检查 {}。", staging.display()))
}

#[tauri::command]
pub(crate) fn preview_asset_migration(state: State<'_, WorkspaceState>, request: MigrationRequest) -> Result<MigrationPreview, String> {
    let _identity = state.file_identity.lock().map_err(|_| "文件状态不可用。")?;
    Ok(plan(&state, &request)?.preview)
}
#[tauri::command]
pub(crate) fn copy_asset_migration(state: State<'_, WorkspaceState>, request: MigrationRequest) -> Result<String, String> {
    execute(&state, request)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::read_absolute;
    const IMAGE: &str = "12345678-1234-4234-8234-123456789abc.png";
    #[test]
    fn rewrite_only_standard_lines_and_preserve_crlf() {
        let original = format!("# 中文\r\n\r\n![图片](a.assets/{IMAGE})\r\n正文\r\n![图片](a.assets/{IMAGE})");
        let (out, names, count) = rewrite(&original, "a.assets", "新 名.assets").unwrap();
        assert_eq!(out, original.replace("a.assets", &encoded_folder("新 名.assets")));
        assert_eq!(names.len(), 1); assert_eq!(count, 2);
        assert!(rewrite(&format!("![other](a.assets/{IMAGE})"), "a.assets", "b.assets").is_err());
        assert!(rewrite(&format!("\x60\x60\x60md\n![图片](a.assets/{IMAGE})\n\x60\x60\x60"), "a.assets", "b.assets").is_err());
        assert!(rewrite(&format!("[x](a%2Eassets/{IMAGE})\n![图片](a.assets/{IMAGE})"), "a.assets", "b.assets").is_err());
    }
    fn fixture() -> (WorkspaceState, PathBuf, MigrationRequest) {
        let root = std::env::temp_dir().join(format!("sm-migration-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let root = dunce::canonicalize(root).unwrap();
        fs::create_dir(root.join("a.assets")).unwrap();
        fs::write(root.join("a.assets").join(IMAGE), b"\x89PNG\r\n\x1a\nsample").unwrap();
        fs::write(root.join("a.md"), format!("\u{feff}# 中文\r\n\r\n![图片](a.assets/{IMAGE})\r\n")).unwrap();
        let state = WorkspaceState::default();
        let file = read_absolute(&state, &root.join("a.md"), Some(&root), Some("utf-8")).unwrap();
        let request = MigrationRequest { document_key: file.key, revision: file.revision, name: "新 名.md".into(), open_keys: vec![], plan_id: None };
        (state, root, request)
    }
    #[test]
    fn plan_is_read_only_and_changes_when_image_changes() {
        let (state, root, request) = fixture();
        let first = plan(&state, &request).unwrap();
        assert_eq!(first.preview.images, 1);
        assert!(!first.target.exists()); assert!(!first.target_folder.exists());
        fs::write(root.join("a.assets").join(IMAGE), b"\x89PNG\r\n\x1a\nchanged").unwrap();
        assert_ne!(plan(&state, &request).unwrap().preview.plan_id, first.preview.plan_id);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn missing_assets_target_conflicts_and_stale_document_are_rejected() {
        let (state, root, request) = fixture();
        fs::create_dir(root.join("新 名.assets")).unwrap();
        assert!(plan(&state, &request).is_err());
        fs::remove_dir(root.join("新 名.assets")).unwrap();
        fs::remove_file(root.join("a.assets").join(IMAGE)).unwrap();
        assert!(plan(&state, &request).is_err());
        fs::write(root.join("a.md"), "changed").unwrap();
        assert!(plan(&state, &request).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn copy_preserves_source_and_publishes_new_document_and_resource() {
        let (state, root, mut request) = fixture();
        let original = fs::read(root.join("a.md")).unwrap();
        let p = plan(&state, &request).unwrap();
        request.plan_id = Some(p.preview.plan_id);
        execute(&state, request).unwrap();
        assert_eq!(fs::read(root.join("a.md")).unwrap(), original);
        assert_eq!(fs::read(root.join("新 名.md")).unwrap(), p.bytes);
        assert_eq!(fs::read(root.join("新 名.assets").join(IMAGE)).unwrap(), fs::read(root.join("a.assets").join(IMAGE)).unwrap());
        assert!(root.join("a.assets").exists());
        fs::remove_dir_all(root).unwrap();
    }
}
