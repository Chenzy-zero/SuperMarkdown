const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const renderer = fs.readFileSync(path.join(__dirname,'../src/app/renderer.mjs'),'utf8');
const start = renderer.indexOf('let recycleSession =');
const end = renderer.indexOf('const fileRename =', start);
assert.ok(start >= 0 && end > start);
function fixture(overrides = {}) {
  const elements = {};
  const calls = [];
  const documents = [];
  const dialog = {open:false, showModal(){this.open=true;},close(){this.open=false;},addEventListener(){}};
  const select = {value:'',options:[],replaceChildren(){this.options=[];this.value='';},
    append(option){this.options.push(option);if(!this.value)this.value=option.value;}};
  elements['recycle-dialog']=dialog;
  elements['recycle-record']=select;
  const $ = id => elements[id] ||= {};
  const context = vm.createContext({
    $, documents, document:{querySelector:()=>dialog.open?dialog:null,createElement:()=>({})},
    canRenameFiles:()=>true, flushRecovery:async()=>{}, rootFolder:{path:'C:/root'},
    loadOperationImpact:overrides.impact || (async()=>({text:'no known references',requiresAck:false})),
    refreshFolder:async()=>{}, showError:err=>{elements.status={textContent:err.message};},
    unwrap:value=>value,
    window:{workspaceFiles:{
      prepareFileRename:async()=>({key:'a',revision:'rev'}),
      recycleDocument:async req=>{calls.push(['delete',req]);return{id:req.id};},
      listRecycledDocuments:async()=>({records:[{token:'one',id:'a.md',revision:'rev',bytes:3,kind:'rename',successorId:'b.md',createdAt:1}],incomplete:false}),
      restoreRecycledDocument:async req=>{calls.push(['restore',req]);return{id:'a.md'};},
      ...overrides,
    }},
  });
  vm.runInContext(renderer.slice(start,end),context);
  return {context,dialog,select,documents,calls,$,open:req=>context.openRecycle(req),confirm:()=>$('recycle-confirm').onclick()};
}
test('closed document delete requires confirmation and rechecks open identities',async()=>{
  const f=fixture();
  await f.open({root:'C:/root',id:'a.md'});
  assert.equal(f.calls.length,0);
  f.documents.push({file:{key:'a'}});
  await f.confirm();
  assert.equal(f.calls.length,0);
  assert.match(f.$('recycle-error').textContent,/关闭/);
  f.documents.length=0;
  await f.confirm();
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0][1].revision,'rev');
  assert.equal(f.dialog.open,false);
});
test('migration record exposes successor and restores only explicitly selected token',async()=>{
  const f=fixture();
  await f.open({root:'C:/root'});
  assert.match(f.select.options[0].textContent,/重命名备份.*a\.md.*b\.md/);
  assert.match(f.$('recycle-description').textContent,/新文档不会删除/);
  assert.equal(f.calls.length,0);
  await f.confirm();
  assert.equal(f.calls[0][0],'restore');
  assert.equal(f.calls[0][1].token,'one');
  assert.equal(f.calls[0][1].expected.id,'a.md');
  assert.equal(f.calls[0][1].expected.revision,'rev');
  assert.equal(f.dialog.open,false);
});
test('cancelled preflight does not populate a later dialog',async()=>{
  let resolve;
  const f=fixture({prepareFileRename:()=>new Promise(r=>{resolve=r;})});
  const pending=f.open({root:'C:/root',id:'a.md'});
  f.$('recycle-cancel').onclick();
  await f.open({root:'C:/root'});
  resolve({key:'a',revision:'rev'});
  await pending;
  assert.match(f.$('recycle-description').textContent,/恢复到原位置/);
  assert.equal(f.calls.length,0);
});

test('delete risk acknowledgement is mandatory and restored record list is not gated',async()=>{
  const f=fixture({impact:async()=>({text:'b.md references a.md',requiresAck:true})});
  await f.open({root:'C:/root',id:'a.md'});
  assert.equal(f.$('recycle-confirm').disabled,true);
  await f.confirm();assert.equal(f.calls.length,0);
  f.$('recycle-impact-ack').checked=true;f.$('recycle-impact-ack').onchange();
  await f.confirm();assert.equal(f.calls.length,1);
  await f.open({root:'C:/root'});assert.equal(f.$('recycle-impact-row').hidden,true);
  assert.equal(f.$('recycle-confirm').disabled,false);
});

test('restore refuses a token not in the displayed snapshot',async()=>{
  const f=fixture(); await f.open({root:'C:/root'});
  f.select.value='unexpected'; f.select.onchange();
  assert.equal(f.$('recycle-confirm').disabled,true);
  await f.confirm(); assert.equal(f.calls.length,0);
});
