//! Copy-first migration and recoverable rename or same-workspace move.
//! Only standalone app-generated image lines in an unambiguous source subset
//! can be rewritten. All other content is retained byte-for-byte on roundtrip.
use std::{collections::BTreeSet, fs::{self, File, OpenOptions}, io::{Read, Write}, path::{Path, PathBuf}};
use percent_encoding::{percent_decode_str, utf8_percent_encode};
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;
use crate::{decode_encoding, encode_text, path_key, revision_of, WorkspaceState, MAX_FILE_BYTES};
use crate::file_rename::{redirected, rename_no_replace, source_path, lifecycle_name, move_directory, simple_move_content};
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
    #[serde(default)]
    rename: bool,
    root: Option<String>,
    id: Option<String>,
    registered: Option<bool>,
    target_directory: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MigrationPreview {
    name: String,
    folder: String,
    images: usize,
    references: usize,
    link_references: usize,
    bytes: usize,
    plan_id: String,
    target_directory: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MigrationOutcome {
    path: String,
    renamed: bool,
    old_key: String,
    key: String,
    name: String,
    revision: String,
    content: String,
    backup_path: Option<String>,
    warning: Option<String>,
    moved: bool,
    id: Option<String>,
    root: Option<String>,
    directory: Option<String>,
}

struct Plan {
    source: PathBuf,
    source_folder: PathBuf,
    target: PathBuf,
    target_folder: PathBuf,
    bytes: Vec<u8>,
    content: String,
    registered: bool,
    destination: Option<(PathBuf, PathBuf)>,
    images: Vec<(String, Vec<u8>)>,
    link_targets: Vec<String>,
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

// Only unindented, standalone [label](relative/path#anchor) lines.
// Reject ambiguous syntax rather than guessing at Markdown source spans.
struct LinkContext<'a> { root: &'a Path, source: &'a str, target: &'a str }

fn ordinary_link(line: &str, ctx: &LinkContext<'_>) -> Result<Option<(String, String)>, String> {
    let Some(body) = line.strip_prefix('[').and_then(|s| s.strip_suffix(')')) else { return Ok(None); };
    let Some((label, raw)) = body.split_once("](") else { return Ok(None); };
    if label.is_empty() || label.chars().any(|c| c.is_control() || "[]()!*_~|".contains(c))
        || raw.is_empty() || raw.chars().any(|c| c.is_whitespace() || c.is_control() || "[]()!*|".contains(c)) {
        return Err("链接语法超出安全改写范围。".into());
    }
    let (path, fragment) = raw.split_once('#').map(|(p,f)| (p, Some(f))).unwrap_or((raw,None));
    if path.is_empty() || path.ends_with('/') || path.ends_with("/.") || path.ends_with("/..")
        || path.to_ascii_lowercase().contains("%2f") || path.to_ascii_lowercase().contains("%5c")
        || fragment.is_some_and(|s| s.is_empty() || s.contains('#')) {
        return Err("不支持空路径、目录末尾分隔符或含歧义的链接。".into());
    }
    let id = crate::reference_audit::relative_target(ctx.source, raw)
        .map_err(|_| "链接不是可确认的工作区内相对路径。")?;
    if id.eq_ignore_ascii_case(ctx.source) || id.eq_ignore_ascii_case(ctx.target)
        || id.split('/').any(|s| s.to_ascii_lowercase().ends_with(".assets"))
        || crate::reference_audit::target_status(ctx.root, &id) != "exists"
        || !fs::symlink_metadata(ctx.root.join(&id)).map_err(|e| e.to_string())?.is_file() {
        return Err("链接指向自身、托管图片、非普通文件或无法确认的目标。".into());
    }
    let mut from: Vec<&str> = ctx.target.split('/').collect();
    from.pop();
    let to: Vec<&str> = id.split('/').collect();
    let shared = from.iter().zip(&to).take_while(|(a,b)| a == b).count();
    // Encode every unsafe segment character, including Markdown punctuation.
    const LINK_ESCAPES: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
        .remove(b'.').remove(b'-').remove(b'_').remove(b'~');
    let mut segments = vec!["..".to_string(); from.len()-shared];
    segments.extend(to[shared..].iter().map(|s| utf8_percent_encode(s, LINK_ESCAPES).to_string()));
    let mut destination = segments.join("/");
    if let Some(fragment) = fragment {
        destination.push('#'); destination.push_str(fragment);
    }
    if crate::reference_audit::relative_target(ctx.target, &destination).ok().as_deref() != Some(id.as_str()) {
        return Err("新链接无法验证为同一目标。".into());
    }
    Ok(Some((format!("[{label}]({destination})"), id)))
}

fn rewrite_with_links(content: &str, old: &str, new: &str, moving: bool, ctx: Option<&LinkContext<'_>>)
    -> Result<(String, BTreeSet<String>, usize, Vec<String>), String> {
    // Refuse contexts which can turn a standalone line into literal text
    // (fences, multiline inline code, HTML blocks, entities, YAML front matter).
    // This is intentionally a small supported subset, not a Markdown parser.
    if content.contains(['\x60', '<', '>', '&', '$', '\\']) || content.lines().any(|line| {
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
    let mut link_targets = Vec::new();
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
            if moving && !simple_move_content(Path::new("document.md"), line) {
                if let Some(ctx) = ctx {
                    if let Some((rewritten, id)) = ordinary_link(line, ctx)? {
                        link_targets.push(id);
                        if link_targets.len() > 256 { return Err("普通链接超出迁移数量限制。".into()); }
                        result.push_str(&rewritten);
                        result.push_str(ending);
                        continue;
                    }
                }
                return Err("文档含无法安全改写的链接或路径依赖，请手动处理。".into());
            }
            result.push_str(line);
        }
        result.push_str(ending);
    }
    if names.is_empty() && link_targets.is_empty() { return Err("未找到可安全迁移的标准插图或普通链接。".into()); }
    Ok((result, names, references, link_targets))
}

#[cfg(test)]
fn rewrite_for_move(content: &str, old: &str, new: &str, moving: bool) -> Result<(String, BTreeSet<String>, usize), String> {
    rewrite_with_links(content, old, new, moving, None).map(|(text, names, count, _)| (text,names,count))
}

#[cfg(test)]
fn rewrite(content: &str, old: &str, new: &str) -> Result<(String, BTreeSet<String>, usize), String> {
    rewrite_for_move(content, old, new, false)
}

fn plan(state: &WorkspaceState, request: &MigrationRequest) -> Result<Plan, String> {
    if !lifecycle_name(&request.name) { return Err("目标文件名无效。".into()); }
    let opened = state.opened_files.lock().map_err(|_| "文档状态不可用。")?;
    let doc = opened.get(&request.document_key).cloned();
    let source = match (&request.root, &request.id, request.registered) {
        (Some(root), Some(id), Some(registered)) if request.rename => {
            if registered != doc.is_some() { return Err("原文档登记状态已变化，请重新预检。".into()); }
            let path = source_path(state, root, id)?;
            if path_key(&path) != request.document_key || doc.as_ref().is_some_and(|d| d.path != path) {
                return Err("原文档身份与授权路径不匹配。".into());
            }
            path
        }
        (None, None, None) => doc.as_ref().ok_or("请先打开已保存 Markdown。")?.path.clone(),
        _ => return Err("图片迁移授权参数不完整。".into()),
    };
    safe_existing(&source, false)?;
    if source.components().any(|part| {
        let lower=part.as_os_str().to_string_lossy().to_ascii_lowercase();
        lower == ".git" || lower.starts_with(".sm-")
    }) { return Err("不允许迁移内部管理或暂存目录中的文档。".into()); }
    if request.rename && fs::metadata(&source).map_err(|e| e.to_string())?.permissions().readonly() {
        return Err("原文档为只读文件，不能重命名。".into());
    }
    let parent = source.parent().ok_or("文档目录无效。")?;
    safe_existing(parent, true)?;
    let ext = source.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    if !matches!(ext.as_str(), "md" | "markdown" | "mdown" | "mkd") {
        return Err("仅支持 Markdown 文件。".into());
    }
    let destination = match (&request.target_directory, &request.root, &request.id, request.registered) {
        (None, _, _, _) => None,
        (Some(id), Some(root), Some(_), Some(_)) if request.rename => {
            let checked = move_directory(state, root, id)?;
            if checked.1.as_path() == parent {
                return Err("目标目录与原目录相同。".into());
            }
            if source.file_name().and_then(|n| n.to_str()) != Some(request.name.as_str()) {
                return Err("移动操作保留原文件名。".into());
            }
            Some(checked)
        }
        _ => return Err("跨目录迁移必须提供授权工作区、源路径及登记状态。".into()),
    };
    let target_parent = destination.as_ref().map(|(_, dir)| dir.as_path()).unwrap_or(parent);
    crate::file_rename::ensure_same_volume(parent,target_parent)?;
    if let Some((root,_))=&destination { crate::file_rename::ensure_same_volume(parent,root)?; }
    let target = target_parent.join(&request.name);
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
    if (destination.is_none() && old.to_lowercase() == new.to_lowercase()) || new.contains(['&', '\x60', '~']) {
        return Err("目标资源目录名与原目录冲突或不适合自动迁移。".into());
    }
    let source_folder = parent.join(&old);
    let target_folder = target_parent.join(&new);
    absent(&target_folder)?;
    let original = bounded_read(&source, MAX_FILE_BYTES as usize)?;
    if revision_of(&original) != request.revision { return Err("磁盘文档已变化，请重新载入。".into()); }
    let (content, encoding, bom) = if let Some(doc) = &doc {
        let (content, bom) = decode_encoding(&original, &doc.encoding)?;
        (content, doc.encoding.clone(), bom)
    } else { crate::decode_text(&original)? };
    if encode_text(&content, &encoding, bom)? != original {
        return Err("原编码无法无损往返，拒绝迁移。".into());
    }
    let source_id;
    let target_id;
    let link_context = if let Some((root, _)) = &destination {
        source_id = source.strip_prefix(root).map_err(|_| "原文档超出工作区。")?
            .to_str().ok_or("原文档路径编码无效。")?.replace('\\', "/");
        target_id = target.strip_prefix(root).map_err(|_| "目标超出工作区。")?
            .to_str().ok_or("目标路径编码无效。")?.replace('\\', "/");
        Some(LinkContext { root, source:&source_id, target:&target_id })
    } else { None };
    let (rewritten, names, references, link_targets) = rewrite_with_links(&content, &old, &new, destination.is_some(), link_context.as_ref())?;
    // A link-only move must not silently abandon an existing asset folder.
    if names.is_empty() { absent(&source_folder)?; }
    else { safe_existing(&source_folder, true)?; }
    let bytes = encode_text(&rewritten, &encoding, bom)?;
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
        "revision": request.revision, "newRevision": revision_of(&bytes), "rename": request.rename, "registered": doc.is_some(), "targetDirectory": request.target_directory, "root": request.root,
        "images": images.iter().map(|(n,b)| (n, revision_of(b))).collect::<Vec<_>>(), "linkTargets": &link_targets,
    });
    let preview = MigrationPreview { name: request.name.clone(), folder: if images.is_empty() { String::new() } else { new }, images: images.len(),
        references, link_references: link_targets.len(), bytes: total, plan_id: revision_of(fingerprint.to_string().as_bytes()), target_directory: request.target_directory.clone() };
    Ok(Plan { source, source_folder, target, target_folder, bytes, content: rewritten, registered: doc.is_some(), destination, images, link_targets, preview })
}
fn write_new(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path).map_err(|e| e.to_string())?;
    file.write_all(bytes).map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())
}

fn execute(state: &WorkspaceState, request: MigrationRequest) -> Result<MigrationOutcome, String> {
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
    let result = (|| -> Result<MigrationOutcome, String> {
        safe_existing(&staging, true)?;
        let staged_assets = staging.join("images");
        if !p.images.is_empty() { fs::create_dir(&staged_assets).map_err(|e| e.to_string())?; }
        for (name, bytes) in &p.images {
            safe_existing(&staged_assets, true)?;
            write_new(&staged_assets.join(name), bytes)?;
        }
        safe_existing(&staging, true)?;
        let staged_doc = staging.join("document.tmp");
        write_new(&staged_doc, &p.bytes)?;
        // Recheck after staging, including resource content changes.
        if !p.images.is_empty() { safe_existing(&p.source_folder, true)?; }
        let current = plan(state, &request)?;
        if current.preview.plan_id != p.preview.plan_id {
            return Err("原文档或图片在迁移期间变化，取消发布。".into());
        }
        if !p.images.is_empty() { safe_existing(&staged_assets, true)?; }
        safe_existing(&staged_doc, false)?;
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
        if !p.images.is_empty() { rename_no_replace(&staged_assets, &p.target_folder)?; }
        rename_no_replace(&staged_doc, &p.target).map_err(|e| format!(
            "新文档发布失败：{e}。原文档和原资源仍保留；如有已发布图片请检查 {}。",
            p.target_folder.display()))?;
        let mut outcome = MigrationOutcome {
            path: crate::path_string(&p.target), renamed: false,
            old_key: request.document_key.clone(), key: path_key(&p.target),
            name: request.name.clone(), revision: revision_of(&p.bytes),
            content: String::new(), backup_path: None, warning: None,
            moved: false, id: None, root: None, directory: None,
        };
        if !request.rename {
            let _ = fs::remove_dir(&staging);
            return Ok(outcome);
        }
        // After publication, any failure is a copy-only outcome, never
        // a destructive rollback. Keep old assets for other documents.
        let retirement = (|| -> Result<(), String> {
            if !p.images.is_empty() { safe_existing(&p.target_folder, true)?; }
            if let Some((root, _)) = &p.destination {
                for id in &p.link_targets {
                    if crate::reference_audit::target_status(root,id) != "exists" || !fs::symlink_metadata(root.join(id)).map_err(|e|e.to_string())?.is_file() {
                        return Err("相对链接目标在发布期间发生变化。".into());
                    }
                }
            }
            if bounded_read(&p.target, MAX_FILE_BYTES as usize)? != p.bytes {
                return Err("新文档发布后发生变化。".into());
            }
            for (name, bytes) in &p.images {
                if bounded_read(&p.target_folder.join(name), MAX_IMAGE_BYTES)?.as_slice() != bytes.as_slice() {
                    return Err("新资源发布后发生变化。".into());
                }
            }
            if revision_of(&bounded_read(&p.source, MAX_FILE_BYTES as usize)?) != request.revision {
                return Err("原文档发布期间发生变化。".into());
            }
            if fs::metadata(&p.source).map_err(|e| e.to_string())?.permissions().readonly() {
                return Err("原文档已变为只读文件。".into());
            }
            let mut opened = state.opened_files.lock().map_err(|_| "文件状态不可用。")?;
            let doc = opened.get(&request.document_key).cloned();
            if doc.is_some() != p.registered || doc.as_ref().is_some_and(|d| d.path != p.source)
                || opened.contains_key(&outcome.key) {
                return Err("原文档或目标身份已变化。".into());
            }
            let content = p.content.clone();
            // Construct new identity metadata before retiring the original.
            let moved_identity = p.destination.as_ref().map(|(root, dir)| {
                let id = p.target.strip_prefix(root).map_err(|_| "目标超出工作区。")?
                    .to_string_lossy().replace('\\', "/");
                Ok::<_, String>((id, crate::path_string(root), crate::path_string(dir)))
            }).transpose()?;
            // Record the original in the shared recovery journal before
            // retiring it. The source assets and successor stay untouched.
            let recovery_root = if let Some(root) = &request.root {
                crate::resolve_path(state, "", root)?.0
            } else {
                doc.as_ref().ok_or("原文档工作区不可用。")?.root.clone()
            };
            let source_id = p.source.strip_prefix(&recovery_root).map_err(|_| "原文档超出工作区。")?
                .to_string_lossy().replace('\\', "/");
            let successor_id = p.target.strip_prefix(&recovery_root).map_err(|_| "迁移目标超出工作区。")?
                .to_string_lossy().replace('\\', "/");
            let original = bounded_read(&p.source, MAX_FILE_BYTES as usize)?;
            if revision_of(&original) != request.revision { return Err("原文档发生变化。".into()); }
            let kind = if p.destination.is_some() { crate::recycle::RecoveryKind::Move } else { crate::recycle::RecoveryKind::Rename };
            crate::file_rename::ensure_same_volume(parent,&recovery_root)?;
            let (record, backup) = crate::recycle::prepare_backup(&recovery_root, &source_id, &original, kind, Some(successor_id))?;
            let backup_path = crate::path_string(&backup);
            if revision_of(&bounded_read(&p.source, MAX_FILE_BYTES as usize)?) != request.revision {
                return Err("原文档在写入备份记录后发生变化。".into());
            }
            if let (Some(root),Some(id))=(&request.root,&request.id) {
                if source_path(state,root,id)? != p.source { return Err("原文档路径已变化。".into()); }
            }
            crate::recycle::verify_prepared_backup(&recovery_root,&record,&backup)?;
            // Recheck successor after journaling as well as before it.
            if bounded_read(&p.target, MAX_FILE_BYTES as usize)? != p.bytes {
                return Err("新文档在备份记录写入后发生变化。".into());
            }
            crate::file_rename::ensure_same_volume(parent,backup.parent().ok_or("回收目录无效。")?)?;
            rename_no_replace(&p.source, &backup)?;
            // No fallible filesystem operation after retiring the original.
            if let Some(mut doc) = doc {
                doc.path = p.target.clone();
                if let Some((root, _)) = &p.destination { doc.root = root.clone(); }
                opened.remove(&request.document_key);
                opened.insert(outcome.key.clone(), doc);
            }
            if let Some((id, root, directory)) = moved_identity {
                outcome.moved = true;
                outcome.id = Some(id);
                outcome.root = Some(root);
                outcome.directory = Some(directory);
            }
            outcome.content = content;
            outcome.renamed = true;
            outcome.backup_path = Some(backup_path);
            let _ = fs::remove_dir(&staging);
            Ok(())
        })();
        if let Err(error) = retirement {
            outcome.warning = Some(format!("新副本已创建，但旧文档未完成重命名：{error}。原文档身份保持不变。"));
            let _ = fs::remove_dir(&staging);
        }
        Ok(outcome)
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
    if request.rename { return Err("复制操作不能确认重命名计划。".into()); }
    execute(&state, request).map(|outcome| outcome.path)
}
#[tauri::command]
pub(crate) fn rename_asset_migration(state: State<'_, WorkspaceState>, request: MigrationRequest) -> Result<MigrationOutcome, String> {
    if !request.rename { return Err("重命名需要独立预览和确认。".into()); }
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
        let request = MigrationRequest { document_key: file.key, revision: file.revision, name: "新 名.md".into(), open_keys: vec![], plan_id: None, rename: false, root: None, id: None, registered: None, target_directory: None };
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
    #[test]
    fn rename_confirmation_is_distinct_from_copy() {
        let (state, root, mut request) = fixture();
        let copy = plan(&state, &request).unwrap().preview.plan_id;
        request.rename = true;
        assert_ne!(plan(&state, &request).unwrap().preview.plan_id, copy);
        request.plan_id = Some(copy);
        assert!(execute(&state, request).is_err());
        assert!(root.join("a.md").exists());
        assert!(!root.join("新 名.md").exists());
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn rename_preserves_original_backup_and_assets_and_migrates_key() {
        let (state, root, mut request) = fixture();
        let original = fs::read(root.join("a.md")).unwrap();
        let old_key = request.document_key.clone();
        request.rename = true;
        request.plan_id = Some(plan(&state, &request).unwrap().preview.plan_id);
        let outcome = execute(&state, request).unwrap();
        assert!(outcome.renamed);
        assert!(!root.join("a.md").exists());
        assert_eq!(fs::read(outcome.backup_path.unwrap()).unwrap(), original);
        assert!(root.join("a.assets").join(IMAGE).exists());
        assert!(root.join("新 名.assets").join(IMAGE).exists());
        assert_eq!(crate::revision_of(&fs::read(root.join("新 名.md")).unwrap()), outcome.revision);
        assert!(outcome.content.contains(&encoded_folder("新 名.assets")));
        crate::add_known_root(&state, &root).unwrap();
        let records = crate::recycle::list_records(&state, &crate::path_string(&root)).unwrap().records;
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].kind, crate::recycle::RecoveryKind::Rename);
        crate::recycle::restore(&state, crate::recycle::RestoreRequest {
            root: crate::path_string(&root), token: records[0].token.clone(), expected: records[0].clone(), open_keys: vec![],
        }).unwrap();
        assert_eq!(fs::read(root.join("a.md")).unwrap(), original);
        assert!(root.join("新 名.md").exists());
        {
            let opened = state.opened_files.lock().unwrap();
            assert!(!opened.contains_key(&old_key));
            assert_eq!(opened.get(&outcome.key).unwrap().path, root.join("新 名.md"));
        }
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn scoped_unopened_asset_rename_does_not_register_a_tab() {
        let (state, root, mut request) = fixture();
        state.opened_files.lock().unwrap().clear();
        crate::add_known_root(&state, &root).unwrap();
        request.rename = true;
        request.root = Some(crate::path_string(&root));
        request.id = Some("a.md".into());
        request.registered = Some(false);
        request.plan_id = Some(plan(&state, &request).unwrap().preview.plan_id);
        request.id = Some("../a.md".into());
        assert!(plan(&state, &request).is_err());
        request.id = Some("a.md".into());
        let outcome = execute(&state, request).unwrap();
        assert!(outcome.renamed);
        assert!(state.opened_files.lock().unwrap().is_empty());
        assert!(root.join("新 名.md").exists());
        assert!(!root.join("a.md").exists());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn ordinary_link_move_preview_preserves_target_and_rejects_unsafe_inputs() {
        let (state, root, mut request) = fixture();
        crate::add_known_root(&state,&root).unwrap();
        fs::create_dir(root.join("sub")).unwrap();
        fs::create_dir(root.join("链接")).unwrap();
        fs::write(root.join("链接/中文 文件.md"), "# 文档").unwrap();
        fs::remove_dir_all(root.join("a.assets")).unwrap();
        let original = "\u{feff}# 中文\r\n\r\n[说明](链接/中文%20文件.md#heading)\r\n";
        fs::write(root.join("a.md"),original).unwrap();
        request.revision=revision_of(original.as_bytes());
        request.rename=true; request.name="a.md".into();
        request.root=Some(crate::path_string(&root)); request.id=Some("a.md".into());
        request.registered=Some(true); request.target_directory=Some("sub".into());
        let p=plan(&state,&request).unwrap();
        assert_eq!(p.preview.images,0);
        assert_eq!(p.preview.link_references,1);
        assert!(p.content.contains("[说明](../%E9%93%BE%E6%8E%A5/%E4%B8%AD%E6%96%87%20%E6%96%87%E4%BB%B6.md#heading)\r\n"));
        assert_eq!(p.link_targets,vec!["链接/中文 文件.md".to_string()]);
        assert!(!p.target.exists() && !p.target_folder.exists());
        let ctx=LinkContext {root:&root,source:"a.md",target:"sub/a.md"};
        for raw in ["[x](../outside.md)","[x](a.md)","[x](missing.md)","[x](https://example.com)","prefix [x](链接/中文%20文件.md)","[x](链接%2F中文%20文件.md)"] {
            assert!(rewrite_with_links(raw,"a.assets","a.assets",true,Some(&ctx)).is_err(),"{raw}");
        }
        fs::remove_file(root.join("链接/中文 文件.md")).unwrap();
        assert!(plan(&state,&request).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn link_only_move_keeps_original_backup_without_creating_assets() {
        let (state, root, mut request)=fixture();
        crate::add_known_root(&state,&root).unwrap();
        fs::create_dir(root.join("sub")).unwrap();
        fs::remove_dir_all(root.join("a.assets")).unwrap();
        fs::write(root.join("b.md"),"target").unwrap();
        let raw=b"[link](b.md)\r\n";
        fs::write(root.join("a.md"),raw).unwrap();
        request.revision=revision_of(raw); request.rename=true; request.name="a.md".into();
        request.root=Some(crate::path_string(&root)); request.id=Some("a.md".into());
        request.registered=Some(true); request.target_directory=Some("sub".into());
        request.plan_id=Some(plan(&state,&request).unwrap().preview.plan_id);
        let result=execute(&state,request).unwrap();
        assert!(result.renamed && result.moved);
        assert_eq!(fs::read(root.join("sub/a.md")).unwrap(),b"[link](../b.md)\r\n");
        assert_eq!(fs::read(result.backup_path.unwrap()).unwrap(),raw);
        assert!(!root.join("sub/a.assets").exists() && !root.join("a.md").exists());
        assert_eq!(fs::read(root.join("b.md")).unwrap(),b"target");
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn asset_move_plan_binds_directory_and_rejects_other_links() {
        let (state, root, mut request) = fixture();
        crate::add_known_root(&state, &root).unwrap();
        fs::create_dir(root.join("sub")).unwrap();
        fs::create_dir(root.join("other")).unwrap();
        request.rename = true;
        request.name = "a.md".into();
        request.root = Some(crate::path_string(&root));
        request.id = Some("a.md".into());
        request.registered = Some(true);
        request.target_directory = Some("sub".into());
        let first = plan(&state, &request).unwrap();
        assert_eq!(first.bytes, fs::read(root.join("a.md")).unwrap());
        assert_eq!(first.target_folder, root.join("sub/a.assets"));
        assert!(!first.target.exists());
        request.target_directory = Some("other".into());
        assert_ne!(first.preview.plan_id, plan(&state, &request).unwrap().preview.plan_id);
        request.target_directory = Some("../outside".into());
        assert!(plan(&state, &request).is_err());
        request.target_directory = Some("".into());
        assert!(plan(&state, &request).is_err());
        request.target_directory = Some("sub".into());
        fs::create_dir(root.join("sub/a.assets")).unwrap();
        assert!(plan(&state, &request).is_err());
        fs::remove_dir(root.join("sub/a.assets")).unwrap();
        assert!(rewrite_for_move(&format!("[link](../b.md)\n![图片](a.assets/{IMAGE})"), "a.assets", "a.assets", true).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn asset_move_preserves_bytes_and_updates_identity_and_backup() {
        let (state, root, mut request) = fixture();
        crate::add_known_root(&state, &root).unwrap();
        fs::create_dir(root.join("中文")).unwrap();
        let original = fs::read(root.join("a.md")).unwrap();
        let old_key = request.document_key.clone();
        request.rename = true;
        request.name = "a.md".into();
        request.root = Some(crate::path_string(&root));
        request.id = Some("a.md".into());
        request.registered = Some(true);
        request.target_directory = Some("中文".into());
        request.plan_id = Some(plan(&state, &request).unwrap().preview.plan_id);
        let result = execute(&state, request).unwrap();
        assert!(result.renamed && result.moved);
        assert_eq!(result.id.as_deref(), Some("中文/a.md"));
        assert_eq!(fs::read(root.join("中文/a.md")).unwrap(), original);
        assert_eq!(fs::read(result.backup_path.unwrap()).unwrap(), original);
        assert_eq!(fs::read(root.join("中文/a.assets").join(IMAGE)).unwrap(), fs::read(root.join("a.assets").join(IMAGE)).unwrap());
        assert!(!root.join("a.md").exists());
        let records = crate::recycle::list_records(&state, &crate::path_string(&root)).unwrap().records;
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].kind, crate::recycle::RecoveryKind::Move);
        crate::recycle::restore(&state, crate::recycle::RestoreRequest {
            root: crate::path_string(&root), token: records[0].token.clone(), expected: records[0].clone(), open_keys: vec![],
        }).unwrap();
        assert_eq!(fs::read(root.join("a.md")).unwrap(), original);
        assert!(root.join("中文/a.md").exists());
        let opened = state.opened_files.lock().unwrap();
        assert!(!opened.contains_key(&old_key));
        assert_eq!(opened.get(&result.key).unwrap().path, root.join("中文/a.md"));
        assert_eq!(opened.get(&result.key).unwrap().root, root);
        drop(opened);
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn locked_original_degrades_to_copy_without_changing_open_identity() {
        use std::os::windows::fs::OpenOptionsExt;
        let (state, root, mut request) = fixture();
        let old_key = request.document_key.clone();
        let original = fs::read(root.join("a.md")).unwrap();
        request.rename = true;
        request.plan_id = Some(plan(&state, &request).unwrap().preview.plan_id);
        // Allow other readers/writers but deny FILE_SHARE_DELETE, which
        // prevents MoveFileExW from retiring the old document.
        let lock = OpenOptions::new().read(true).share_mode(0x1 | 0x2)
            .open(root.join("a.md")).unwrap();
        let result = execute(&state, request).unwrap();
        assert!(!result.renamed);
        assert!(result.warning.is_some());
        assert!(result.backup_path.is_none());
        assert_eq!(fs::read(root.join("a.md")).unwrap(), original);
        assert!(root.join("新 名.md").exists());
        assert!(root.join("a.assets").join(IMAGE).exists());
        assert!(root.join("新 名.assets").join(IMAGE).exists());
        {
            let opened = state.opened_files.lock().unwrap();
            assert_eq!(opened.get(&old_key).unwrap().path, root.join("a.md"));
            assert!(!opened.contains_key(&result.key));
        }
        drop(lock);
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
