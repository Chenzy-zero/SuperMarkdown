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
