// Only named documents are session metadata; untitled/dirty text is the
// existing recovery mechanism's responsibility.
const MAX_TABS=32;
function safeMode(mode){return ['visual','source','text'].includes(mode)?mode:'visual';}
export function captureSession({documents,folder,left,right,rightMode,layout,activePane}){
  const named=new Map();
  for(const item of documents){
    if(item.file?.key&&item.key===item.file.key&&!named.has(item.key))
      named.set(item.key,{key:item.key,mode:item.kind==='text'?'text':safeMode(item.mode)});
  }
  // Keep active identities when a large session exceeds the cap, preserve
  // original tab order among selected entries.
  const keep=new Set([left,right].filter(k=>named.has(k)));
  for(const key of named.keys()){if(keep.size>=MAX_TABS)break;keep.add(key);}
  const tabs=[...named.values()].filter(tab=>keep.has(tab.key));
  let leftKey=keep.has(left)?left:null;
  let rightKey=keep.has(right)?right:null;
  if(layout==='sync'&&(!leftKey||leftKey!==rightKey||named.get(leftKey)?.mode==='text'))layout='single';
  if(!['files','sync'].includes(layout))layout='single';
  if(layout==='files'&&leftKey===rightKey)rightKey=null;
  if(layout==='single'){rightKey=null;activePane='left';}
  if(!rightKey||activePane!=='right')activePane='left';
  if(!leftKey&&layout==='single')leftKey=tabs[0]?.key??null;
  return {tabs,folder:folder||null,leftKey,rightKey,layout,activePane,
    rightMode:rightKey?(layout==='sync'?'source':named.get(rightKey)?.mode==='text'?'text':safeMode(rightMode)):null};
}


// Open saved named tabs in saved order, keeping any already restored drafts.
// Limit total newly opened text (UTF-16 estimate) to avoid huge startup buffers.
export async function restoreNamedSession({snapshot,existing,open,make,progress=()=>{},maxBytes=64*1024*1024}){
  const result=[],warnings=[],seen=new Set();
  let bytes=0;
  for(const [index,tab] of snapshot.tabs.entries()){
    progress(index+1,snapshot.tabs.length);
    if(seen.has(tab.key))continue;
    seen.add(tab.key);
    if(existing.has(tab.key)){result.push(existing.get(tab.key));continue;}
    try{
      if(bytes>=maxBytes)throw Error('启动恢复文本总量已达限制，请手动打开。');
      const file=await open(tab.key);
      if(!file||file.key!==tab.key||typeof file.content!=='string')throw Error('文件身份或内容无效。');
      const size=file.content.length*2;
      if(bytes+size>maxBytes)throw Error('启动恢复文本总量超限，请手动打开。');
      const item=make(file,tab);
      result.push(item);bytes+=size;
    }catch(error){warnings.push(tab.path+'：'+(error.message||String(error)));}
  }
  for(const [key,item] of existing)if(!seen.has(key))result.push(item);
  return {documents:result,warnings};
}
export function planRestoredLayout(snapshot,documents){
  const byKey=new Map(documents.map(item=>[item.key,item]));
  let leftKey=byKey.has(snapshot.leftKey)?snapshot.leftKey:null;
  let rightKey=byKey.has(snapshot.rightKey)?snapshot.rightKey:null;
  let layout=snapshot.layout;
  if(layout==='sync'&&(!leftKey||leftKey!==rightKey||byKey.get(leftKey)?.kind!=='markdown'))layout='single';
  if(!['files','sync'].includes(layout))layout='single';
  if(layout==='files'&&(!rightKey||rightKey===leftKey))layout='single';
  if(layout==='single'){rightKey=null;leftKey=leftKey||documents[0]?.key||null;}
  if(layout==='files'&&!leftKey)leftKey=documents.find(item=>item.key!==rightKey)?.key||null;
  return {layout,leftKey,rightKey,activePane:rightKey&&snapshot.activePane==='right'?'right':'left',
    rightMode:rightKey?(layout==='sync'?'source':byKey.get(rightKey)?.kind==='text'?'text':snapshot.rightMode==='source'?'source':'visual'):null};
}
