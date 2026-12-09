//! Versioned recent path metadata, deliberately separate from drafts.json.
use std::{fs,io::Read,path::{Path,PathBuf},sync::Mutex,time::{SystemTime,UNIX_EPOCH}};
use serde::{Deserialize,Serialize};
use tauri::{AppHandle,State};
use crate::{WorkspaceState,app_data_dir,path_key,path_string,write_json_atomic,with_file_folder,open_folder};
const MAX_ENTRIES:usize=30;
const MAX_BYTES:u64=512*1024;
const MAX_PATH:usize=4096;
#[derive(Default)]
pub(crate) struct SessionState { gate:Mutex<()> }
#[derive(Clone,Debug,Deserialize,Serialize)]
#[serde(rename_all="camelCase")]
struct Entry { kind:String,path:String,visited_at:u64 }
#[derive(Debug,Deserialize,Serialize)]
#[serde(rename_all="camelCase")]
struct History { version:u32,entries:Vec<Entry> }
impl Default for History {fn default()->Self{Self{version:1,entries:vec![]}}}
#[derive(Deserialize)]
pub(crate) struct RecordRequest { kind:String,key:String }
#[derive(Deserialize)]
pub(crate) struct EntryRequest { kind:String,path:String }
fn kind_ok(kind:&str)->bool{matches!(kind,"file"|"folder")}
fn valid_path(path:&str)->bool{
    path.len()<=MAX_PATH && !path.chars().any(char::is_control) && Path::new(path).is_absolute()
        && !Path::new(path).components().any(|p| {
            let name=p.as_os_str().to_string_lossy().to_ascii_lowercase();
            name==".git"||name.starts_with(".sm-")
        })
}
fn load(file:&Path)->Result<History,String>{
    let stream=match fs::File::open(file){
        Ok(f)=>f,Err(e) if e.kind()==std::io::ErrorKind::NotFound=>return Ok(History::default()),Err(e)=>return Err(e.to_string())
    };
    let mut data=vec![];stream.take(MAX_BYTES+1).read_to_end(&mut data).map_err(|e|e.to_string())?;
    if data.len() as u64>MAX_BYTES{return Err("最近记录文件超限，原文件已保留。".into());}
    let history:History=serde_json::from_slice(&data).map_err(|_|"最近记录格式无效，原文件已保留。")?;
    if history.version!=1||history.entries.len()>MAX_ENTRIES||history.entries.iter().any(|e|!kind_ok(&e.kind)||!valid_path(&e.path)){
        return Err("最近记录版本或路径无效，原文件已保留。".into());
    }
    Ok(history)
}
fn store(file:&Path,history:&History)->Result<(),String>{
    write_json_atomic(file,&serde_json::to_value(history).map_err(|e|e.to_string())?)
}
fn same(entry:&Entry,kind:&str,path:&str)->bool{
    entry.kind==kind&&path_key(Path::new(&entry.path))==path_key(Path::new(path))
}
fn touch(history:&mut History,kind:&str,path:&str,now:u64){
    history.entries.retain(|entry|!same(entry,kind,path));
    history.entries.insert(0,Entry{kind:kind.into(),path:path.into(),visited_at:now});
    history.entries.truncate(MAX_ENTRIES);
}
fn timestamp()->u64{SystemTime::now().duration_since(UNIX_EPOCH).map(|d|d.as_secs()).unwrap_or(0)}
fn history_file(app:&AppHandle)->Result<PathBuf,String>{Ok(app_data_dir(app)?.join("recent-v1.json"))}
fn registered(state:&WorkspaceState,request:&RecordRequest)->Result<String,String>{
    let path=match request.kind.as_str(){
        "file"=>state.opened_files.lock().map_err(|_|"文件状态不可用。")?.get(&request.key).map(|f|f.path.clone()).ok_or("文件尚未打开。")?,
        "folder"=>{
            let path=PathBuf::from(&request.key);
            if !state.known_roots.lock().map_err(|_|"目录状态不可用。")?.contains(&path){return Err("文件夹尚未打开。".into());}
            path
        }
        _=>return Err("最近记录类型无效。".into())
    };
    let canonical=dunce::canonicalize(&path).map_err(|e|e.to_string())?;
    if canonical!=path||!valid_path(&path_string(&canonical))|| (request.kind=="file"&&!canonical.is_file())|| (request.kind=="folder"&&!canonical.is_dir()){
        return Err("最近记录路径无效或已改变。".into());
    }
    Ok(path_string(&canonical))
}
#[tauri::command]
pub(crate) fn recent_list(app:AppHandle,session:State<'_,SessionState>)->Result<serde_json::Value,String>{
    let _gate=session.gate.lock().map_err(|_|"最近记录状态不可用。")?;
    Ok(serde_json::to_value(load(&history_file(&app)?)?).map_err(|e|e.to_string())?)
}
#[tauri::command]
pub(crate) fn recent_record(app:AppHandle,state:State<'_,WorkspaceState>,session:State<'_,SessionState>,request:RecordRequest)->Result<(),String>{
    let path=registered(&state,&request)?;
    let _gate=session.gate.lock().map_err(|_|"最近记录状态不可用。")?;
    let file=history_file(&app)?;
    let mut history=load(&file)?;
    touch(&mut history,&request.kind,&path,timestamp());
    store(&file,&history)
}
#[tauri::command]
pub(crate) fn recent_remove(app:AppHandle,session:State<'_,SessionState>,request:EntryRequest)->Result<(),String>{
    let _gate=session.gate.lock().map_err(|_|"最近记录状态不可用。")?;
    let file=history_file(&app)?;let mut history=load(&file)?;
    history.entries.retain(|e|!same(e,&request.kind,&request.path));
    store(&file,&history)
}
#[tauri::command]
pub(crate) fn recent_clear(app:AppHandle,session:State<'_,SessionState>)->Result<(),String>{
    let _gate=session.gate.lock().map_err(|_|"最近记录状态不可用。")?;
    let file=history_file(&app)?;
    // An invalid/unknown-version file must not be silently overwritten.
    load(&file)?;
    store(&file,&History::default())
}
#[tauri::command]
pub(crate) fn recent_open(app:AppHandle,state:State<'_,WorkspaceState>,session:State<'_,SessionState>,request:EntryRequest)->Result<serde_json::Value,String>{
    let _gate=session.gate.lock().map_err(|_|"最近记录状态不可用。")?;
    let history=load(&history_file(&app)?)?;
    let entry=history.entries.iter().find(|e|same(e,&request.kind,&request.path)).ok_or("最近记录已移除，请刷新。")?;
    // Only a previously registered exact canonical path, not an arbitrary IPC path.
    let path=Path::new(&entry.path);
    let canonical=dunce::canonicalize(path).map_err(|_|"最近路径已失效或无权限，可移除该记录。")?;
    if canonical!=path||!valid_path(&path_string(&canonical)){return Err("最近路径身份已改变，请重新选择文件。".into());}
    match entry.kind.as_str(){
        "file"=>serde_json::to_value(with_file_folder(&state,&canonical)?).map_err(|e|e.to_string()),
        "folder"=>Ok(serde_json::json!({"folder":open_folder(&state,&canonical,true)?})),
        _=>Err("最近记录类型无效。".into())
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn recent_order_dedup_and_limit(){
        let mut h=History::default();
        for n in 0..40{touch(&mut h,"file",&format!("C:/test/{n}.md"),n);}
        assert_eq!(h.entries.len(),30);
        touch(&mut h,"file","C:/test/20.md",100);
        assert_eq!(h.entries[0].visited_at,100);
        assert_eq!(h.entries.iter().filter(|e|e.path=="C:/test/20.md").count(),1);
        touch(&mut h,"folder","C:/test/20.md",101);
        assert_eq!(h.entries[0].kind,"folder");
    }
    #[test]fn corrupt_or_unknown_history_preserved(){
        let root=std::env::temp_dir().join(format!("sm-recent-{}",uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();let file=root.join("recent-v1.json");
        assert!(load(&file).unwrap().entries.is_empty());
        for data in [b"not json".as_slice(),b"{\"version\":2,\"entries\":[]}".as_slice()]{
            fs::write(&file,data).unwrap();assert!(load(&file).is_err());assert_eq!(fs::read(&file).unwrap(),data);
        }
        store(&file,&History::default()).unwrap();assert!(load(&file).unwrap().entries.is_empty());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]fn unregistered_paths_cannot_be_recorded(){
        let state=WorkspaceState::default();
        assert!(registered(&state,&RecordRequest{kind:"file".into(),key:"unknown".into()}).is_err());
        assert!(registered(&state,&RecordRequest{kind:"folder".into(),key:"unknown".into()}).is_err());
        assert!(!valid_path("relative.md"));assert!(!valid_path("bad\0path"));
    }
}


// Session metadata is independent from recents and drafts. No document bytes,
// revision baselines or unsaved content are accepted by this API.
const MAX_TABS:usize=32;
#[derive(Debug,Clone,Deserialize,Serialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct TabRequest { key:String,mode:String }
#[derive(Debug,Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub(crate) struct SnapshotRequest {
    tabs:Vec<TabRequest>,folder:Option<String>,left_key:Option<String>,right_key:Option<String>,
    layout:String,active_pane:String,right_mode:Option<String>
}
#[derive(Debug,Clone,Deserialize,Serialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct SessionTab { key:String,path:String,mode:String,selected_encoding:Option<String> }
#[derive(Debug,Deserialize,Serialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct Snapshot {
    version:u32,tabs:Vec<SessionTab>,folder:Option<String>,left_key:Option<String>,right_key:Option<String>,
    layout:String,active_pane:String,right_mode:Option<String>
}
fn mode_ok(mode:&str)->bool{matches!(mode,"visual"|"source"|"text")}
fn encoding_ok(encoding:&str)->bool{
    matches!(encoding,"utf-8"|"utf-16le"|"utf-16be"|"ascii"|"gbk"|"gb18030"|"big5"|"windows-1252"|"latin1")
}
fn validate_snapshot(snapshot:&Snapshot)->Result<(),String>{
    if snapshot.version!=1||snapshot.tabs.len()>MAX_TABS
        ||!matches!(snapshot.layout.as_str(),"single"|"files"|"sync")
        ||!matches!(snapshot.active_pane.as_str(),"left"|"right")
        ||snapshot.folder.as_ref().is_some_and(|p|!valid_path(p))
        ||snapshot.right_mode.as_ref().is_some_and(|m|!mode_ok(m))
    {return Err("会话版本或布局无效，原记录已保留。".into());}
    let mut keys=std::collections::HashSet::new();
    for tab in &snapshot.tabs{
        if !valid_path(&tab.path)||tab.key!=path_key(Path::new(&tab.path))||!mode_ok(&tab.mode)
            ||tab.selected_encoding.as_ref().is_some_and(|e|!encoding_ok(e))||!keys.insert(tab.key.as_str()){
            return Err("会话标签身份或编码无效，原记录已保留。".into());
        }
    }
    if snapshot.left_key.as_ref().is_some_and(|k|!keys.contains(k.as_str()))
        ||snapshot.right_key.as_ref().is_some_and(|k|!keys.contains(k.as_str()))
        ||(snapshot.layout=="single"&&(snapshot.right_key.is_some()||snapshot.right_mode.is_some()||snapshot.active_pane!="left"))
        ||(snapshot.layout=="files"&&snapshot.left_key.is_some()&&snapshot.left_key==snapshot.right_key)
        ||(snapshot.layout=="sync"&&(snapshot.left_key.is_none()||snapshot.left_key!=snapshot.right_key||snapshot.right_mode.as_deref()!=Some("source")))
        ||(snapshot.active_pane=="right"&&snapshot.right_key.is_none())
        ||(snapshot.right_key.is_some()!=snapshot.right_mode.is_some())
    {return Err("会话活动标签与布局不一致。".into());}
    Ok(())
}
fn snapshot_file(app:&AppHandle)->Result<PathBuf,String>{Ok(app_data_dir(app)?.join("session-v1.json"))}
fn load_snapshot(file:&Path)->Result<Option<Snapshot>,String>{
    let stream=match fs::File::open(file){
        Ok(f)=>f,Err(e) if e.kind()==std::io::ErrorKind::NotFound=>return Ok(None),Err(e)=>return Err(e.to_string())
    };
    let mut data=vec![];stream.take(MAX_BYTES+1).read_to_end(&mut data).map_err(|e|e.to_string())?;
    if data.len() as u64>MAX_BYTES{return Err("会话记录超限，原文件已保留。".into());}
    let snapshot:Snapshot=serde_json::from_slice(&data).map_err(|_|"会话记录格式无效，原文件已保留。")?;
    validate_snapshot(&snapshot)?;
    Ok(Some(snapshot))
}
fn from_request(state:&WorkspaceState,request:SnapshotRequest)->Result<Snapshot,String>{
    if request.tabs.len()>MAX_TABS{return Err("会话标签数量超限。".into());}
    let opened=state.opened_files.lock().map_err(|_|"文件状态不可用。")?;
    let mut tabs=Vec::with_capacity(request.tabs.len());
    for tab in request.tabs{
        let item=opened.get(&tab.key).ok_or("会话文件尚未登记。")?;
        // Use only the Rust-owned identity, not a path supplied by the renderer.
        // A previously opened path can now be missing; defer disk checks to restore.
        let path=path_string(&item.path);
        tabs.push(SessionTab{key:tab.key,path,mode:tab.mode,selected_encoding:item.selected_encoding.clone()});
    }
    drop(opened);
    if let Some(folder)=request.folder.as_ref(){
        if !state.known_roots.lock().map_err(|_|"目录状态不可用。")?.contains(Path::new(folder)){
            return Err("会话工作文件夹尚未登记。".into());
        }
    }
    let snapshot=Snapshot{version:1,tabs,folder:request.folder,left_key:request.left_key,right_key:request.right_key,
        layout:request.layout,active_pane:request.active_pane,right_mode:request.right_mode};
    validate_snapshot(&snapshot)?;
    Ok(snapshot)
}
#[tauri::command]
pub(crate) fn session_load(app:AppHandle,session:State<'_,SessionState>)->Result<serde_json::Value,String>{
    let _gate=session.gate.lock().map_err(|_|"会话状态不可用。")?;
    serde_json::to_value(load_snapshot(&snapshot_file(&app)?)?).map_err(|e|e.to_string())
}
#[tauri::command]
pub(crate) fn session_save(app:AppHandle,state:State<'_,WorkspaceState>,session:State<'_,SessionState>,request:SnapshotRequest)->Result<(),String>{
    let _gate=session.gate.lock().map_err(|_|"会话状态不可用。")?;
    let snapshot=from_request(&state,request)?;
    let file=snapshot_file(&app)?;
    // Fail closed: never overwrite corrupt or future-version session data.
    load_snapshot(&file)?;
    let value=serde_json::to_value(&snapshot).map_err(|e|e.to_string())?;
    if value.to_string().len() as u64>MAX_BYTES{return Err("会话记录超限。".into());}
    write_json_atomic(&file,&value)
}

#[cfg(test)]
mod snapshot_tests {
    use super::*;
    fn empty()->SnapshotRequest{SnapshotRequest{tabs:vec![],folder:None,left_key:None,right_key:None,layout:"single".into(),active_pane:"left".into(),right_mode:None}}
    #[test]
    fn snapshot_rejects_unknown_keys_and_unregistered_folder(){
        let state=WorkspaceState::default();
        let mut request=empty();request.tabs.push(TabRequest{key:"unknown".into(),mode:"source".into()});
        assert!(from_request(&state,request).is_err());
        let mut request=empty();request.folder=Some("unknown".into());
        assert!(from_request(&state,request).is_err());
    }
    #[test]
    fn named_snapshot_uses_backend_path_encoding_and_no_content(){
        let state=WorkspaceState::default();
        let path=std::env::temp_dir().join("session-test.md");
        let key=path_key(&path);
        state.opened_files.lock().unwrap().insert(key.clone(),crate::OpenedFile{
            path:path.clone(),encoding:"gb18030".into(),bom:false,root:path.parent().unwrap().to_path_buf(),selected_encoding:Some("gb18030".into())
        });
        let mut request=empty();request.tabs.push(TabRequest{key:key.clone(),mode:"source".into()});request.left_key=Some(key.clone());
        let snapshot=from_request(&state,request).unwrap();assert_eq!(snapshot.tabs[0].path,path_string(&path));
        assert_eq!(snapshot.tabs[0].selected_encoding.as_deref(),Some("gb18030"));
        let value=serde_json::to_value(snapshot).unwrap();assert!(value["tabs"][0].get("content").is_none());
        assert!(value["tabs"][0].get("savedText").is_none());
    }
    #[test]
    fn malformed_snapshot_and_unknown_version_are_preserved(){
        let root=std::env::temp_dir().join(format!("sm-session-{}",uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();let file=root.join("session-v1.json");
        assert!(load_snapshot(&file).unwrap().is_none());
        let snapshot=from_request(&WorkspaceState::default(),empty()).unwrap();
        let mut value=serde_json::to_value(snapshot).unwrap();
        write_json_atomic(&file,&value).unwrap();assert!(load_snapshot(&file).unwrap().is_some());
        value["version"]=serde_json::json!(2);write_json_atomic(&file,&value).unwrap();
        let before=fs::read(&file).unwrap();assert!(load_snapshot(&file).is_err());assert_eq!(fs::read(&file).unwrap(),before);
        value["version"]=serde_json::json!(1);value["activePane"]=serde_json::json!("right");
        write_json_atomic(&file,&value).unwrap();assert!(load_snapshot(&file).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}


// Restoration only reads paths from the validated on-disk session. Never
// authorize a renderer-provided absolute path or silently follow a redirect.
fn restore_path(path:&str,key:Option<&str>)->Result<PathBuf,String>{
    if !valid_path(path){return Err("会话路径无效。".into());}
    let original=Path::new(path);
    let canonical=dunce::canonicalize(original).map_err(|_|"路径不存在或无访问权限。")?;
    if canonical!=original||key.is_some_and(|k|path_key(&canonical)!=k){
        return Err("会话路径身份已改变，请手动重新打开。".into());
    }
    Ok(canonical)
}
fn restore_tab(state:&WorkspaceState,tab:&SessionTab)->Result<crate::FileInfo,String>{
    let path=restore_path(&tab.path,Some(&tab.key))?;
    let file=crate::read_absolute(state,&path,None,tab.selected_encoding.as_deref())?;
    if file.key!=tab.key||Path::new(&file.path)!=path{return Err("会话文件身份已改变。".into());}
    crate::add_known_root(state,Path::new(&file.root))?;
    Ok(file)
}
fn restore_enabled(app:&AppHandle)->Result<(),String>{
    if crate::read_preferences(app)?.get("startupSession").and_then(serde_json::Value::as_str)!=Some("restore"){
        return Err("未启用启动会话恢复。".into());
    }
    Ok(())
}
#[tauri::command]
pub(crate) async fn session_open_tab(app:AppHandle,key:String)->Result<crate::FileInfo,String>{
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move||{
        restore_enabled(&app)?;
        let session=app.state::<SessionState>();
        let _gate=session.gate.lock().map_err(|_|"会话状态不可用。")?;
        let snapshot=load_snapshot(&snapshot_file(&app)?)?.ok_or("没有会话记录。")?;
        let tab=snapshot.tabs.iter().find(|t|t.key==key).ok_or("标签不在保存的会话中。")?;
        restore_tab(&app.state::<WorkspaceState>(),tab)
    }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub(crate) async fn session_open_folder(app:AppHandle)->Result<Option<crate::FolderInfo>,String>{
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move||{
        restore_enabled(&app)?;
        let session=app.state::<SessionState>();
        let _gate=session.gate.lock().map_err(|_|"会话状态不可用。")?;
        let snapshot=load_snapshot(&snapshot_file(&app)?)?.ok_or("没有会话记录。")?;
        let Some(folder)=snapshot.folder else{return Ok(None)};
        let canonical=restore_path(&folder,None)?;
        open_folder(&app.state::<WorkspaceState>(),&canonical,true).map(Some)
    }).await.map_err(|e|e.to_string())?
}
#[cfg(test)]
mod restore_tests{
    use super::*;
    #[test]
    fn missing_restore_path_is_not_authorized(){
        let missing=std::env::temp_dir().join(format!("sm-missing-{}.md",uuid::Uuid::new_v4()));
        assert!(restore_path(&path_string(&missing),Some(&path_key(&missing))).is_err());
        assert!(restore_path("relative.md",None).is_err());
    }
    #[test]
    fn restore_registered_tab_preserves_encoding_and_rejects_wrong_identity(){
        let root=std::env::temp_dir().join(format!("sm-restore-{}",uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();let root=dunce::canonicalize(root).unwrap();
        let path=root.join("中文.md");fs::write(&path,[0xd6,0xd0,0xce,0xc4]).unwrap();
        let state=WorkspaceState::default();
        let mut tab=SessionTab{key:path_key(&path),path:path_string(&path),mode:"source".into(),selected_encoding:Some("gb18030".into())};
        let file=restore_tab(&state,&tab).unwrap();
        assert_eq!(file.content,"中文");assert_eq!(file.selected_encoding.as_deref(),Some("gb18030"));
        assert!(state.known_roots.lock().unwrap().contains(&root));
        tab.key="wrong".into();assert!(restore_tab(&state,&tab).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
