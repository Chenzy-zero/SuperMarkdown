//! Workspace-local, recoverable single-document deletion. No permanent delete.
use std::{fs, io::{Read, Write}, path::{Path, PathBuf}};
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;
use crate::{WorkspaceState, resolve_path, path_key, path_string, revision_of, decode_text, MAX_FILE_BYTES};
use crate::file_rename::{source_path, move_directory, redirected, rename_no_replace, valid_name};

const FOLDER: &str = ".sm-recycle";
pub(crate) fn protected_path(path: &Path) -> bool {
    path.components().any(|part| part.as_os_str().to_string_lossy().eq_ignore_ascii_case(FOLDER))
}
pub(crate) fn reject_protected(path: &Path) -> Result<(), String> {
    if protected_path(path) { Err("工作区回收站内容只能通过恢复操作访问。".into()) } else { Ok(()) }
}
const MAX_RECORD: u64 = 64 * 1024;
const MAX_LIST: usize = 512;
const MAX_SCAN: usize = 4096;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DeleteRequest {
    root: String, id: String, revision: String,
    #[serde(default)]
    open_keys: Vec<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RestoreRequest {
    pub(crate) root: String, pub(crate) token: String,
    pub(crate) expected: Record,
    #[serde(default)]
    pub(crate) open_keys: Vec<String>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Record {
    pub(crate) token: String, id: String, revision: String, bytes: usize,
    created_at: u64,
    #[serde(default)]
    pub(crate) kind: RecoveryKind,
    #[serde(default)]
    successor_id: Option<String>,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RecoveryKind {
    #[default]
    Delete,
    Rename,
    Move,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecycleList {
    pub(crate) records: Vec<Record>, incomplete: bool,
    invalid_count: usize,
}

fn directory(path: &Path) -> Result<(), String> {
    let info = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !info.is_dir() || redirected(&info) || dunce::canonicalize(path).map_err(|e| e.to_string())? != path {
        return Err("回收目录不安全。".into());
    }
    Ok(())
}
fn read_file(path: &Path, limit: u64) -> Result<Vec<u8>, String> {
    let info = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !info.is_file() || redirected(&info) || info.len() > limit
        || dunce::canonicalize(path).map_err(|e| e.to_string())? != path {
        return Err("文件不安全或超出大小限制。".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(path).map_err(|e| e.to_string())?.take(limit + 1)
        .read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > limit { return Err("文件超出大小限制。".into()); }
    Ok(bytes)
}
fn absent(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
        Ok(_) => Err("目标已存在，不会覆盖。".into()),
    }
}
fn root_path(state: &WorkspaceState, root: &str) -> Result<PathBuf, String> {
    let (root, _) = resolve_path(state, "", root)?;
    directory(&root)?;
    Ok(root)
}
fn recycle_folder(root: &Path, create: bool) -> Result<Option<PathBuf>, String> {
    let folder = root.join(FOLDER);
    match fs::symlink_metadata(&folder) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            if !create { return Ok(None); }
            fs::create_dir(&folder).map_err(|e| e.to_string())?;
        }
        Err(e) => return Err(e.to_string()),
        Ok(_) => {}
    }
    directory(&folder)?;
    Ok(Some(folder))
}
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 4096 && id.split('/').all(|s| {
        let lower = s.to_ascii_lowercase();
        valid_name(s) && !lower.starts_with(".sm-") && lower != ".git"
    })
}
fn token_valid(token: &str) -> bool {
    Uuid::parse_str(token).map(|v| v.to_string() == token).unwrap_or(false)
}
fn record_at(entry: &Path, token: &str) -> Result<Record, String> {
    if !token_valid(token) { return Err("回收记录编号无效。".into()); }
    directory(entry)?;
    let bytes = read_file(&entry.join("record.json"), MAX_RECORD)?;
    let record: Record = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    if record.token != token || !valid_id(&record.id) || record.revision.len() != 64
        || !record.revision.bytes().all(|b| b.is_ascii_hexdigit()) || record.bytes as u64 > MAX_FILE_BYTES {
        return Err("回收记录内容无效。".into());
    }
    if match record.kind {
        RecoveryKind::Delete => record.successor_id.is_some(),
        _ => record.successor_id.as_ref().is_none_or(|id| !valid_id(id) || id == &record.id),
    } {
        return Err("回收记录操作类型或迁移目标无效。".into());
    }
    Ok(record)
}

// Caller owns file_identity. Persist the record first, then let the caller
// move the source with the same no-replace primitive. No cleanup of failed
// records containing data. Both delete and asset migration use this journal.
pub(crate) fn prepare_backup(root: &Path, id: &str, bytes: &[u8], kind: RecoveryKind, successor_id: Option<String>) -> Result<(Record, PathBuf), String> {
    if !valid_id(id) || bytes.len() as u64 > MAX_FILE_BYTES
        || match kind {
            RecoveryKind::Delete => successor_id.is_some(),
            _ => successor_id.as_ref().is_none_or(|s| !valid_id(s) || s == id),
        } {
        return Err("备份路径或操作类型无效。".into());
    }
    directory(root)?;
    let folder = recycle_folder(root, true)?.ok_or("回收目录不可用。")?;
    let token = Uuid::new_v4().to_string();
    let entry = folder.join(&token);
    fs::create_dir(&entry).map_err(|e| e.to_string())?;
    directory(&entry)?;
    let record = Record {
        token, id: id.to_string(), revision: revision_of(bytes),
        bytes: bytes.len(), kind, successor_id,
        created_at: std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map_err(|e| e.to_string())?.as_secs(),
    };
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(entry.join("record.json"))
        .map_err(|e| e.to_string())?;
    file.write_all(&serde_json::to_vec(&record).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())?;
    drop(file);
    directory(&entry)?;
    Ok((record, entry.join("document")))
}
// Confirm the exact prepared journal and its unused destination just before
// retiring a document. Caller holds file_identity; filesystem races remain.
pub(crate) fn verify_prepared_backup(root: &Path, record: &Record, stored: &Path) -> Result<(), String> {
    directory(root)?;
    let folder = recycle_folder(root, false)?.ok_or("回收目录不存在。")?;
    let entry = folder.join(&record.token);
    if stored != entry.join("document") || record_at(&entry, &record.token)? != *record {
        return Err("备份记录在操作期间发生变化，保留原文件。".into());
    }
    absent(stored)
}
// Read-only backup inventory. The caller holds file_identity. A token
// cannot be used to read an arbitrary file or an unverified backup.
pub(crate) fn audit_backup_tokens(root: &Path, limit: usize) -> Result<(Vec<String>, bool), String> {
    let Some(folder) = recycle_folder(root, false)? else { return Ok((vec![], false)); };
    let mut tokens = vec![];
    let mut incomplete = false;
    for (i, entry) in fs::read_dir(folder).map_err(|e| e.to_string())?.enumerate() {
        if i >= limit.min(MAX_SCAN) { incomplete = true; break; }
        let Ok(entry) = entry else { incomplete = true; continue; };
        let token = entry.file_name().to_string_lossy().into_owned();
        if !token_valid(&token) { incomplete = true; continue; }
        tokens.push(token);
    }
    tokens.sort();
    Ok((tokens, incomplete))
}

pub(crate) fn audit_backup(root: &Path, token: &str, limit: u64) -> Result<Option<(String, Vec<u8>)>, String> {
    if !token_valid(token) { return Err("回收记录编号无效。".into()); }
    let folder = recycle_folder(root, false)?.ok_or("回收目录不存在。")?;
    let entry = folder.join(token);
    let record = record_at(&entry, token)?;
    let stored = entry.join("document");
    match fs::symlink_metadata(&stored) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
        Ok(_) => {}
    }
    let bytes = read_file(&stored, limit)?;
    if bytes.len() != record.bytes || revision_of(&bytes) != record.revision {
        return Err("回收文档校验失败。".into());
    }
    Ok(Some((record.id, bytes)))
}

fn delete(state: &WorkspaceState, request: DeleteRequest) -> Result<Record, String> {
    let _identity = state.file_identity.lock().map_err(|_| "文件状态不可用。")?;
    if !valid_id(&request.id) { return Err("文件路径无效或属于内部管理目录。".into()); }
    if !cfg!(windows) { return Err("当前仅支持 Windows 原生无覆盖回收。".into()); }
    let root = root_path(state, &request.root)?;
    let source = source_path(state, &request.root, &request.id)?;
    let key = path_key(&source);
    if request.open_keys.contains(&key) { return Err("请先保存并关闭此文件的标签页。".into()); }
    let mut opened = state.opened_files.lock().map_err(|_| "文件状态不可用。")?;
    let info = fs::symlink_metadata(&source).map_err(|e| e.to_string())?;
    if info.permissions().readonly() { return Err("只读文件不能移入回收站。".into()); }
    let bytes = read_file(&source, MAX_FILE_BYTES)?;
    decode_text(&bytes)?;
    if revision_of(&bytes) != request.revision { return Err("文件已变化，请重新预检。".into()); }
    crate::file_rename::ensure_same_volume(source.parent().ok_or("源目录无效。")?,&root)?;
    let (record, stored) = prepare_backup(&root, &request.id, &bytes, RecoveryKind::Delete, None)?;
    if source_path(state, &request.root, &request.id)? != source
        || revision_of(&read_file(&source, MAX_FILE_BYTES)?) != record.revision {
        return Err("文件在回收前发生变化；原文件保留。".into());
    }
    verify_prepared_backup(&root, &record, &stored)?;
    crate::file_rename::ensure_same_volume(source.parent().ok_or("源目录无效。")?,stored.parent().ok_or("回收目录无效。")?)?;
    rename_no_replace(&source, &stored).map_err(|e| format!("移入回收站失败，原文件保留：{e}"))?;
    opened.remove(&key);
    Ok(record)
}
pub(crate) fn list_records(state: &WorkspaceState, root: &str) -> Result<RecycleList, String> {
    let _identity = state.file_identity.lock().map_err(|_| "文件状态不可用。")?;
    let root = root_path(state, root)?;
    let mut result = RecycleList { records: Vec::new(), incomplete: false, invalid_count: 0 };
    let Some(folder) = recycle_folder(&root, false)? else { return Ok(result); };
    for (i, entry) in fs::read_dir(folder).map_err(|e| e.to_string())?.enumerate() {
        if i >= MAX_SCAN { result.incomplete = true; break; }
        let Ok(entry) = entry else { result.incomplete = true; result.invalid_count += 1; continue; };
        let token = entry.file_name().to_string_lossy().into_owned();
        let checked = (|| -> Result<Option<Record>, String> {
            let record = record_at(&entry.path(), &token)?;
            match fs::symlink_metadata(entry.path().join("document")) {
                Ok(info) if info.is_file() && !redirected(&info) && info.len() == record.bytes as u64 => Ok(Some(record)),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
                _ => Err("回收内容不安全。".into()),
            }
        })();
        match checked {
            Ok(Some(record)) => result.records.push(record),
            // Retain metadata for interrupted or already-restored records.
            Ok(None) => {},
            Err(_) => { result.incomplete = true; result.invalid_count += 1; },
        }
    }
    result.records.sort_by(|a,b| b.created_at.cmp(&a.created_at).then_with(|| a.token.cmp(&b.token)));
    if result.records.len() > MAX_LIST { result.records.truncate(MAX_LIST); result.incomplete = true; }
    Ok(result)
}
pub(crate) fn restore(state: &WorkspaceState, request: RestoreRequest) -> Result<Record, String> {
    let _identity = state.file_identity.lock().map_err(|_| "文件状态不可用。")?;
    if !cfg!(windows) { return Err("当前仅支持 Windows 原生无覆盖恢复。".into()); }
    if !token_valid(&request.token) { return Err("回收记录编号无效。".into()); }
    let root = root_path(state, &request.root)?;
    let folder = recycle_folder(&root, false)?.ok_or("回收站不存在。")?;
    let entry = folder.join(&request.token);
    let record = record_at(&entry, &request.token)?;
    if record != request.expected {
        return Err("回收记录已变化，请关闭并重新打开回收站确认。".into());
    }
    let (parent, name) = record.id.rsplit_once('/').unwrap_or(("", &record.id));
    let (_, destination) = move_directory(state, &request.root, parent)?;
    let target = destination.join(name);
    let key = path_key(&target);
    let opened = state.opened_files.lock().map_err(|_| "文件状态不可用。")?;
    if opened.contains_key(&key) || request.open_keys.contains(&key) {
        return Err("目标文件身份已登记，不能覆盖。".into());
    }
    absent(&target)?;
    let stored = entry.join("document");
    let bytes = read_file(&stored, MAX_FILE_BYTES)?;
    if bytes.len() != record.bytes || revision_of(&bytes) != record.revision {
        return Err("回收文档校验失败，保留原回收记录。".into());
    }
    directory(&entry)?;
    if move_directory(state, &request.root, parent)?.1 != destination {
        return Err("目标目录已变化。".into());
    }
    directory(&folder)?;
    if record_at(&entry, &request.token)? != record || read_file(&stored, MAX_FILE_BYTES)? != bytes {
        return Err("回收记录或文档在恢复前发生变化，保留回收数据。".into());
    }
    crate::file_rename::ensure_same_volume(&entry,&destination)?;
    rename_no_replace(&stored, &target)?;
    // Metadata intentionally remains; never recursively clean recovery data.
    Ok(record)
}
#[tauri::command]
pub(crate) fn recycle_document(state: State<'_, WorkspaceState>, request: DeleteRequest) -> Result<Record, String> {
    delete(&state, request)
}
#[tauri::command]
pub(crate) fn list_recycled_documents(state: State<'_, WorkspaceState>, root: String) -> Result<RecycleList, String> {
    list_records(&state, &root)
}
#[tauri::command]
pub(crate) fn restore_recycled_document(state: State<'_, WorkspaceState>, request: RestoreRequest) -> Result<Record, String> {
    restore(&state, request)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn protected_ids_and_token_validation() {
        for id in ["../a.md","a.assets/a.md",".sm-recycle/a.md",".git/config","sub\\a.md"] {
            assert!(!valid_id(id), "{id}");
        }
        assert!(valid_id("中文/a.md"));
        assert!(!token_valid("../outside"));
        assert!(protected_path(Path::new("root/.SM-RECYCLE/item/document")));
        assert!(!protected_path(Path::new("root/.sm-recycle-notes/a.md")));
    }
    #[test]
    fn legacy_records_deserialize_and_invalid_records_are_reported() {
        let root = std::env::temp_dir().join(format!("sm-recycle-test-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let root = dunce::canonicalize(root).unwrap();
        let state = WorkspaceState::default();
        crate::add_known_root(&state, &root).unwrap();
        let (record, stored) = prepare_backup(&root,"a.md",b"old",RecoveryKind::Delete,None).unwrap();
        let json = stored.with_file_name("record.json");
        let mut legacy: serde_json::Value = serde_json::from_slice(&fs::read(&json).unwrap()).unwrap();
        legacy.as_object_mut().unwrap().remove("kind");
        legacy.as_object_mut().unwrap().remove("successorId");
        fs::write(&json, serde_json::to_vec(&legacy).unwrap()).unwrap();
        fs::write(&stored,b"old").unwrap();
        assert_eq!(record_at(stored.parent().unwrap(),&record.token).unwrap().kind,RecoveryKind::Delete);
        fs::write(root.join(FOLDER).join("unknown"),b"bad").unwrap();
        let result = list_records(&state,&path_string(&root)).unwrap();
        assert_eq!(result.records.len(),1);
        assert!(result.incomplete);
        assert_eq!(result.invalid_count,1);
        fs::write(&stored,b"longer").unwrap();
        assert!(list_records(&state,&path_string(&root)).unwrap().records.is_empty());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn prepared_backup_rejects_changed_record_or_occupied_destination() {
        let root = std::env::temp_dir().join(format!("sm-recycle-prepare-{}",Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let root = dunce::canonicalize(root).unwrap();
        let (record,stored)=prepare_backup(&root,"a.md",b"original",RecoveryKind::Delete,None).unwrap();
        assert!(verify_prepared_backup(&root,&record,&stored).is_ok());
        let mut changed=record.clone();
        changed.id="other.md".into();
        let json=stored.with_file_name("record.json");
        fs::write(&json,serde_json::to_vec(&changed).unwrap()).unwrap();
        assert!(verify_prepared_backup(&root,&record,&stored).is_err());
        fs::write(&json,serde_json::to_vec(&record).unwrap()).unwrap();
        fs::write(&stored,b"existing").unwrap();
        assert!(verify_prepared_backup(&root,&record,&stored).is_err());
        assert_eq!(fs::read(&stored).unwrap(),b"existing");
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn roundtrip_keeps_bytes_assets_and_refuses_conflicts() {
        let root = std::env::temp_dir().join(format!("sm-recycle-test-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let root = dunce::canonicalize(root).unwrap();
        let state = WorkspaceState::default();
        crate::add_known_root(&state, &root).unwrap();
        let content = b"\xef\xbb\xbf# title\r\n";
        fs::write(root.join("a.md"), content).unwrap();
        fs::create_dir(root.join("a.assets")).unwrap();
        fs::write(root.join("a.assets/image.png"), b"keep").unwrap();
        let request = |open_keys| DeleteRequest {root:path_string(&root),id:"a.md".into(),revision:revision_of(content),open_keys};
        assert!(delete(&state, request(vec![path_key(&root.join("a.md"))])).is_err());
        assert!(root.join("a.md").exists());
        let record = delete(&state, request(vec![])).unwrap();
        assert!(!root.join("a.md").exists());
        assert!(root.join("a.assets/image.png").exists());
        assert_eq!(list_records(&state,&path_string(&root)).unwrap().records.len(),1);
        let stored = root.join(FOLDER).join(&record.token).join("document");
        assert!(crate::read_absolute(&state,&stored,Some(&root),None).is_err());
        assert!(crate::resolve_path(&state,&format!("{FOLDER}/{}/record.json",record.token),&path_string(&root)).is_err());
        let restore_req = || RestoreRequest{root:path_string(&root),token:record.token.clone(),expected:record.clone(),open_keys:vec![]};
        let json = stored.with_file_name("record.json");
        let mut altered = record.clone();
        altered.id = "different.md".into();
        fs::write(&json, serde_json::to_vec(&altered).unwrap()).unwrap();
        assert!(restore(&state,restore_req()).is_err());
        assert!(!root.join("different.md").exists() && stored.exists());
        fs::write(&json, serde_json::to_vec(&record).unwrap()).unwrap();
        let tampered = vec![b'x'; content.len()];
        fs::write(&stored,&tampered).unwrap();
        assert!(restore(&state,restore_req()).is_err());
        assert!(stored.exists() && !root.join("a.md").exists());
        fs::write(&stored,content).unwrap();
        fs::write(root.join("a.md"), b"collision").unwrap();
        assert!(restore(&state,restore_req()).is_err());
        assert_eq!(fs::read(root.join("a.md")).unwrap(),b"collision");
        fs::remove_file(root.join("a.md")).unwrap();
        restore(&state,restore_req()).unwrap();
        assert_eq!(fs::read(root.join("a.md")).unwrap(),content);
        assert!(list_records(&state,&path_string(&root)).unwrap().records.is_empty());
        fs::remove_dir_all(root).unwrap();
    }
}
