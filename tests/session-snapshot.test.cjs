const test=require('node:test');
const assert=require('node:assert/strict');
const named=(key,mode='source')=>({key,kind:'markdown',mode,file:{key,path:'secret-path'},history:{current:{markdown:'unsaved'}},savedText:'saved'});
test('snapshot contains metadata only, preserves named order, right pane and active side',async()=>{
 const {captureSession}=await import('../src/app/session-snapshot.mjs');
 const result=captureSession({documents:[named('a'),{key:'untitled:1',history:{current:{markdown:'secret'}}},named('b','visual'),named('c')],folder:'C:/workspace',left:'a',right:'c',rightMode:'source',layout:'files',activePane:'right'});
 assert.deepEqual(result,{tabs:[{key:'a',mode:'source'},{key:'b',mode:'visual'},{key:'c',mode:'source'}],folder:'C:/workspace',leftKey:'a',rightKey:'c',rightMode:'source',layout:'files',activePane:'right'});
 assert.doesNotMatch(JSON.stringify(result),/secret|unsaved|savedText|history/);
});
test('untitled sync and missing sides degrade safely, bounded tabs retain active identities',async()=>{
 const {captureSession}=await import('../src/app/session-snapshot.mjs');
 const docs=Array.from({length:40},(_,i)=>named('k'+i));
 let result=captureSession({documents:docs,left:'k39',right:'k38',layout:'files',activePane:'right',rightMode:'visual'});
 assert.equal(result.tabs.length,32);
 assert.deepEqual(result.tabs.slice(-2).map(t=>t.key),['k38','k39']);
 assert.equal(result.rightKey,'k38');
 result=captureSession({documents:docs,left:'untitled',right:'untitled',layout:'sync',activePane:'right'});
 assert.equal(result.layout,'single');assert.equal(result.activePane,'left');assert.equal(result.rightKey,null);
});
test('sync restores a single identity and source right mode, no duplicate tab',async()=>{
 const {captureSession}=await import('../src/app/session-snapshot.mjs');
 const result=captureSession({documents:[named('a','visual'),named('a')],left:'a',right:'a',layout:'sync',activePane:'right',rightMode:'visual'});
 assert.equal(result.tabs.length,1);assert.equal(result.layout,'sync');assert.equal(result.leftKey,result.rightKey);
 assert.equal(result.rightMode,'source');
});


test('restore keeps draft object, preserves saved order, skips missing file, appends unnamed draft',async()=>{
 const {restoreNamedSession}=await import('../src/app/session-snapshot.mjs');
 const draft=named('b'),untitled={key:'untitled:x'},opened=[];
 const snapshot={tabs:['a','b','missing','c'].map(key=>({key,path:key,mode:'source'}))};
 const result=await restoreNamedSession({snapshot,existing:new Map([['b',draft],['untitled:x',untitled]]),
 open:async key=>{opened.push(key);if(key==='missing')throw Error('不存在');return {key,content:'disk'};},
 make:file=>named(file.key)});
 assert.deepEqual(opened,['a','missing','c']);
 assert.deepEqual(result.documents.map(item=>item.key),['a','b','c','untitled:x']);
 assert.equal(result.documents[1],draft);assert.equal(result.documents[4-1],untitled);
 assert.equal(result.warnings.length,1);assert.match(result.warnings[0],/missing.*不存在/);
});
test('restore rejects mismatched identity and cumulative text overflow without replacing drafts',async()=>{
 const {restoreNamedSession}=await import('../src/app/session-snapshot.mjs');
 const result=await restoreNamedSession({snapshot:{tabs:['a','b','c'].map(key=>({key,path:key}))},existing:new Map(),
 open:async key=>({key:key==='a'?'wrong':key,content:'1234'}),make:file=>named(file.key),maxBytes:8});
 assert.deepEqual(result.documents.map(item=>item.key),['b']);assert.equal(result.warnings.length,2);
});
test('restored layout preserves right active pane and degrades when either identity fails',async()=>{
 const {planRestoredLayout}=await import('../src/app/session-snapshot.mjs');
 const snapshot={leftKey:'a',rightKey:'b',rightMode:'source',activePane:'right',layout:'files'};
 assert.deepEqual(planRestoredLayout(snapshot,[named('a'),named('b')]),{layout:'files',leftKey:'a',rightKey:'b',rightMode:'source',activePane:'right'});
 assert.deepEqual(planRestoredLayout(snapshot,[named('a')]),{layout:'single',leftKey:'a',rightKey:null,rightMode:null,activePane:'left'});
 const sync={...snapshot,rightKey:'a',layout:'sync'};
 assert.equal(planRestoredLayout(sync,[named('a')]).rightMode,'source');
 assert.equal(planRestoredLayout(sync,[]).layout,'single');
});
