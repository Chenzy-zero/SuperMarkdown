// Serialized operations: clear/remove cannot race with a queued visit.
export function bindRecentHistory({host,dialog,list,note,clear,close,accept,onError,dom=document}){
  let pending=Promise.resolve(),generation=0,busy=false;
  const enabled=typeof host.recentList==='function';
  const unwrap=result=>{if(result?.error)throw Error(result.error);return result;};
  function queue(action){
    const next=pending.catch(()=>{}).then(action);
    pending=next.catch(()=>{});
    return next;
  }
  function record(kind,key){
    if(!enabled||!key)return;
    queue(async()=>unwrap(await host.recentRecord({kind,key}))).catch(onError);
  }
  async function refresh(){
    const token=++generation;
    const result=unwrap(await host.recentList());
    if(!dialog.open||token!==generation)return;
    list.replaceChildren();
    for(const entry of result.entries){
      const row=dom.createElement('div');row.className='recent-entry';
      const open=dom.createElement('button');open.type='button';open.className='recent-open';
      open.textContent=(entry.kind==='folder'?'文件夹 · ':'文件 · ')+entry.path;
      open.title=entry.path+' · '+new Date(entry.visitedAt*1000).toLocaleString();
      open.onclick=()=>run(async()=>{
        const result=unwrap(await host.recentOpen({kind:entry.kind,path:entry.path}));
        // Accept uses existing tab identity; never replace an unsaved buffer.
        accept(result);dialog.close();
      });
      const remove=dom.createElement('button');remove.type='button';remove.className='recent-remove';remove.textContent='移除';
      remove.setAttribute('aria-label','移除最近记录 '+entry.path);
      remove.onclick=()=>run(async()=>{unwrap(await host.recentRemove({kind:entry.kind,path:entry.path}));await refresh();});
      row.append(open,remove);list.append(row);
    }
    note.textContent=result.entries.length?'仅记录路径及访问时间，移除记录不会删除文件。':'暂无最近记录。';
  }
  async function run(action){
    if(busy||!dialog.open)return;
    busy=true;clear.disabled=close.disabled=true;
    try{await queue(action);}catch(error){if(dialog.open)note.textContent=error.message;onError(error);}
    finally{busy=false;clear.disabled=close.disabled=false;}
  }
  close.onclick=()=>{if(!busy)dialog.close();};
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  dialog.addEventListener('close',()=>{generation++;list.replaceChildren();});
  clear.onclick=()=>run(async()=>{unwrap(await host.recentClear());await refresh();});
  return {record,flush:()=>pending,open(){
    if(!enabled||dialog.open)return;
    list.replaceChildren();note.textContent='正在读取最近记录…';dialog.showModal();
    return run(refresh);
  }};
}
