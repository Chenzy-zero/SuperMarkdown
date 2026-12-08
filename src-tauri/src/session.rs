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
