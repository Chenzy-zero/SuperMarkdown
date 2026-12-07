//! Bounded, read-only workspace reference inventory. Never intentionally
//! follows reparse points, reads reference targets, fetches network resources,
//! or claims orphan status. External filesystem races remain possible.
use std::{fs, io::Read, path::{Path, PathBuf}};
use serde::{Deserialize, Serialize};
use tauri::State;
use crate::{WorkspaceState, resolve_path, decode_text, revision_of};
use crate::file_rename::{redirected, valid_name};

const MAX_ENTRIES: usize = 4096;
const MAX_DOCS: usize = 128;
const MAX_DOC: u64 = 512 * 1024;
const MAX_BYTES: u64 = 8 * 1024 * 1024;
const MAX_REFS: usize = 512;
const MAX_PATH: usize = 2048;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AuditDocument { id: String, revision: String, content: String }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Inventory {
    documents: Vec<AuditDocument>, skipped: usize, truncated: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Reference { path: String, kind: String }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReferenceGroup { id: String, revision: String, references: Vec<Reference> }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CheckRequest { root: String, groups: Vec<ReferenceGroup> }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CheckedReference {
    source: String, path: String, kind: String,
    target_id: Option<String>, status: &'static str,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CheckResult { references: Vec<CheckedReference>, stale_documents: usize }

fn internal(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower == ".git" || lower.starts_with(".sm-")
}
fn markdown(path: &Path) -> bool {
    matches!(path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase().as_str(),
        "md" | "markdown" | "mdown" | "mkd")
}
fn id_for(root: &Path, path: &Path) -> Option<String> {
    let id = path.strip_prefix(root).ok()?.to_str()?.replace('\\', "/");
    if id.len() > MAX_PATH { return None; }
    Some(id)
}
fn read_document(path: &Path, limit: u64) -> Result<Vec<u8>, String> {
    let info = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !info.is_file() || redirected(&info) || info.len() > limit
        || dunce::canonicalize(path).map_err(|e| e.to_string())? != path {
        return Err("文档不安全或超出扫描上限。".into());
    }
    let mut data = Vec::new();
    fs::File::open(path).map_err(|e| e.to_string())?.take(limit + 1)
        .read_to_end(&mut data).map_err(|e| e.to_string())?;
    if data.len() as u64 > limit { return Err("文档超出扫描上限。".into()); }
    Ok(data)
}
fn inventory(state: &WorkspaceState, root: &str) -> Result<Inventory, String> {
    let _lock = state.file_identity.lock().map_err(|_| "文件状态不可用。")?;
    let (root, _) = resolve_path(state, "", root)?;
    let mut out = Inventory { documents: vec![], skipped: 0, truncated: false };
    let mut stack = vec![root.clone()];
    let mut entries = 0;
    let mut total = 0;
    'walk: while let Some(dir) = stack.pop() {
        let info = match fs::symlink_metadata(&dir) { Ok(v) => v, Err(_) => { out.skipped += 1; continue; } };
        if !info.is_dir() || redirected(&info) || dunce::canonicalize(&dir).ok().as_ref() != Some(&dir) {
            out.skipped += 1; continue;
        }
        let children = match fs::read_dir(&dir) { Ok(v) => v, Err(_) => { out.skipped += 1; continue; } };
        for entry in children {
            entries += 1;
            if entries > MAX_ENTRIES { out.truncated = true; break 'walk; }
            let Ok(entry) = entry else { out.skipped += 1; continue; };
            let name = entry.file_name();
            let Some(name) = name.to_str() else { out.skipped += 1; continue; };
            if internal(name) || name.to_ascii_lowercase().ends_with(".assets") {
                // Managed image directories are not document scan roots.
                continue;
            }
            let path = entry.path();
            let info = match fs::symlink_metadata(&path) { Ok(v) => v, Err(_) => { out.skipped += 1; continue; } };
            if redirected(&info) || !valid_name(name) { out.skipped += 1; continue; }
            if info.is_dir() { stack.push(path); continue; }
            if !info.is_file() || !markdown(&path) { continue; }
            if out.documents.len() >= MAX_DOCS || total >= MAX_BYTES {
                out.truncated = true; break 'walk;
            }
            let Some(id) = id_for(&root, &path) else { out.skipped += 1; continue; };
            let limit = MAX_DOC.min(MAX_BYTES - total);
            match read_document(&path, limit).and_then(|data| {
                let (content, _, _) = decode_text(&data)?;
                Ok((data, content))
            }) {
                Ok((data, content)) => {
                    total += data.len() as u64;
                    out.documents.push(AuditDocument { id, revision: revision_of(&data), content });
                }
                Err(_) => { out.skipped += 1; }
            }
        }
    }
    out.documents.sort_by(|a,b| a.id.cmp(&b.id));
    Ok(out)
}

// Percent decoding is done once. A decoded path is always relative to the
// document parent and stays inside the authorized workspace. Never probe
// drive/UNC paths, URI schemes, internal directories or malformed escapes.
fn relative_target(source: &str, raw: &str) -> Result<String, &'static str> {
    if raw.is_empty() || raw.len() > MAX_PATH || raw.chars().any(char::is_control) { return Err("unsupported"); }
    if raw.starts_with('#') { return Err("fragment"); }
    let before_fragment = raw.split('#').next().unwrap_or("");
    if before_fragment.starts_with("//") || before_fragment.contains(':') { return Err("external"); }
    if before_fragment.starts_with('/') || before_fragment.contains('\\') || before_fragment.contains('?') {
        return Err("unsupported");
    }
    let b = before_fragment.as_bytes();
    for (i, &c) in b.iter().enumerate() {
        if c == b'%' && !(b.get(i+1).is_some_and(u8::is_ascii_hexdigit) && b.get(i+2).is_some_and(u8::is_ascii_hexdigit)) {
            return Err("unsupported");
        }
    }
    let decoded = percent_encoding::percent_decode_str(before_fragment).decode_utf8().map_err(|_| "unsupported")?;
    if decoded.starts_with('/') || decoded.contains(['\\', ':', '?']) || decoded.chars().any(char::is_control) {
        return Err("unsupported");
    }
    let mut parts: Vec<&str> = source.split('/').collect();
    parts.pop();
    for part in decoded.split('/') {
        match part {
            "" | "." => {},
            ".." => { if parts.pop().is_none() { return Err("outside"); } },
            s => {
                let lower = s.to_ascii_lowercase();
                if internal(s) || !(valid_name(s) || (lower.ends_with(".assets") && valid_name(&s[..s.len()-7]))) {
                    return Err("unsupported");
                }
                parts.push(s);
            }
        }
    }
    let id = parts.join("/");
    if id.is_empty() || id.len() > MAX_PATH { return Err("unsupported"); }
    Ok(id)
}
fn target_status(root: &Path, id: &str) -> &'static str {
    let mut path = root.to_path_buf();
    for segment in id.split('/') {
        path.push(segment);
        match fs::symlink_metadata(&path) {
            Ok(info) => {
                if redirected(&info) { return "unsafe"; }
                if dunce::canonicalize(&path).ok().as_ref() != Some(&path) {
                    // Windows casing differences and external changes are
                    // intentionally reported as unverified, not missing.
                    return "unsafe";
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return "missing",
            Err(_) => return "unverified",
        }
    }
    "exists"
}
fn checked_source(root: &Path, id: &str) -> Result<PathBuf, String> {
    // Check each path component before advancing, instead of resolving the
    // complete path through a possibly redirected parent.
    if id.is_empty() || id.len() > MAX_PATH || !markdown(Path::new(id))
        || id.split('/').any(|s| internal(s) || !valid_name(s)) {
        return Err("源文档路径无效。".into());
    }
    let mut path = root.to_path_buf();
    let mut segments = id.split('/').peekable();
    while let Some(segment) = segments.next() {
        path.push(segment);
        let info = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        if redirected(&info) || (if segments.peek().is_some() { !info.is_dir() } else { !info.is_file() })
            || dunce::canonicalize(&path).ok().as_ref() != Some(&path) {
            return Err("源文档路径不安全或发生变化。".into());
        }
    }
    Ok(path)
}
fn check(state: &WorkspaceState, request: CheckRequest) -> Result<CheckResult, String> {
    let _lock = state.file_identity.lock().map_err(|_| "文件状态不可用。")?;
    if request.groups.len() > MAX_DOCS || request.groups.iter().map(|g|g.references.len()).sum::<usize>() > MAX_REFS {
        return Err("引用检查超过数量限制。".into());
    }
    let (root, _) = resolve_path(state, "", &request.root)?;
    let mut out = CheckResult { references: vec![], stale_documents: 0 };
    let mut remaining = MAX_BYTES;
    for group in request.groups {
        if group.id.len() > MAX_PATH || group.id.split('/').any(internal) || !markdown(Path::new(&group.id)) {
            return Err("源文档路径无效。".into());
        }
        let current = checked_source(&root, &group.id)
            .and_then(|p| read_document(&p, MAX_DOC.min(remaining)));
        match current {
            Ok(data) if revision_of(&data) == group.revision => { remaining -= data.len() as u64; }
            _ => { out.stale_documents += 1; continue; }
        }
        for reference in group.references {
            if reference.path.len() > MAX_PATH || !matches!(reference.kind.as_str(), "image" | "link") {
                return Err("引用参数无效。".into());
            }
            let (target_id, status) = match relative_target(&group.id, &reference.path) {
                Ok(id) => { let status = target_status(&root, &id); (Some(id), status) }
                Err(status) => (None, status),
            };
            out.references.push(CheckedReference { source: group.id.clone(), path: reference.path, kind: reference.kind, target_id, status });
        }
    }
    Ok(out)
}
#[tauri::command]
pub(crate) fn reference_inventory(state: State<'_, WorkspaceState>, root: String) -> Result<Inventory,String> {
    inventory(&state, &root)
}
#[tauri::command]
pub(crate) fn check_workspace_references(state: State<'_, WorkspaceState>, request: CheckRequest) -> Result<CheckResult,String> {
    check(&state, request)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn normalization_never_escapes_or_follows_external_paths() {
        assert_eq!(relative_target("docs/a.md","../图片/a%20b.png#x").unwrap(),"图片/a b.png");
        assert_eq!(relative_target("docs/a.md","a.assets/one.png").unwrap(),"docs/a.assets/one.png");
        for p in ["../../outside","%2e%2e/%2e%2e/a","C:/a","//server/file","https://example.com/a","%2Fetc/a","a%5Cb","a%ZZ","../.sm-recycle/x","../.git/config"] {
            assert!(relative_target("docs/a.md",p).is_err(),"{p}");
        }
        assert_eq!(relative_target("docs/a.md","#heading"),Err("fragment"));
    }
    #[test]
    fn inventory_and_checks_are_read_only_and_revision_bound() {
        let root = std::env::temp_dir().join(format!("sm-ref-test-{}",uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let root = dunce::canonicalize(root).unwrap();
        let state = WorkspaceState::default();
        crate::add_known_root(&state,&root).unwrap();
        fs::create_dir(root.join("docs")).unwrap();
        fs::create_dir(root.join(".sm-recycle")).unwrap();
        fs::write(root.join(".sm-recycle/secret.md"),"hidden").unwrap();
        fs::write(root.join("docs/a.md"),"[b](../b.md)").unwrap();
        fs::write(root.join("b.md"),"# b").unwrap();
        let inv = inventory(&state,&crate::path_string(&root)).unwrap();
        assert_eq!(inv.documents.len(),2);
        let a = inv.documents.iter().find(|d| d.id=="docs/a.md").unwrap();
        let request = || CheckRequest {root:crate::path_string(&root),groups:vec![ReferenceGroup {
            id:a.id.clone(),revision:a.revision.clone(),references:vec![
                Reference{path:"../b.md".into(),kind:"link".into()},
                Reference{path:"missing.png".into(),kind:"image".into()},
                Reference{path:"../../outside".into(),kind:"link".into()},
            ],
        }]};
        let checked=check(&state,request()).unwrap();
        assert_eq!(checked.references.iter().map(|r|r.status).collect::<Vec<_>>(),vec!["exists","missing","outside"]);
        assert!(checked_source(&root,"../outside.md").is_err());
        assert!(checked_source(&root,".sm-recycle/secret.md").is_err());
        fs::write(root.join("docs/a.md"),"changed").unwrap();
        assert_eq!(check(&state,request()).unwrap().stale_documents,1);
        assert!(state.opened_files.lock().unwrap().is_empty());
        fs::remove_dir_all(root).unwrap();
    }
}
