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
