const test = require('node:test');
const assert = require('node:assert/strict');

async function fixture(prepare, rename, assets = {}) {
  const { bindFileRename } = await import('../src/app/file-rename.mjs');
  const handlers = {};
  const dialog = { open: false, addEventListener: (name, cb) => { handlers[name] = cb; },
    showModal() { this.open = true; }, close() { this.open = false; handlers.close(); } };
  const submit = {}, input = { focus() {}, select() {} }, error = {}, cancel = {};
  const form = { querySelector: () => submit }, successes = [];
  const api = bindFileRename({ dialog, form, input, error, cancel, prepare, rename,
    ...assets, canStart: () => !dialog.open, onSuccess: async (...args) => { successes.push(args); } });
  return { api, dialog, form, submit, input, error, cancel, successes, handlers };
}
const root = { id: 'folder/a.md', root: 'C:/test' };
const event = { preventDefault() {} };
test('rename submits the original scope, file ID and revision, then refreshes only that scope', async () => {
  const calls = [];
  const f = await fixture(async () => ({ name: 'a.md', revision: 'rev' }),
    async request => { calls.push(request); return { id: 'folder/中文.md' }; });
  await f.api.open(root);
  f.input.value = '中文.md';
  await f.form.onsubmit(event);
  assert.deepEqual(calls, [{ ...root, name: '中文.md', revision: 'rev' }]);
  assert.deepEqual(f.successes, [[{ id: 'folder/中文.md' }, root.root]]);
  assert.equal(f.dialog.open, false);
});
test('cancelled preflight cannot re-enable a later modal or submit a stale revision', async () => {
  let release;
  const f = await fixture(() => new Promise(resolve => { release = resolve; }),
    async () => { assert.fail('must not rename'); });
  const waiting = f.api.open(root);
  assert.equal(f.submit.disabled, true);
  f.cancel.onclick();
  release({ name: 'a.md', revision: 'old' });
  await waiting;
  await f.form.onsubmit(event);
  assert.equal(f.submit.disabled, true);
});
test('failed backend operation leaves dialog open and supports safe retry', async () => {
  const f = await fixture(async () => ({ name: 'a.md', revision: 'rev' }),
    async () => { throw new Error('目标文件已存在'); });
  await f.api.open(root);
  f.input.value = 'b.md';
  await f.form.onsubmit(event);
  assert.equal(f.dialog.open, true);
  assert.equal(f.error.textContent, '目标文件已存在');
  assert.equal(f.submit.disabled, false);
  assert.equal(f.successes.length, 0);
});

test('open rename requires clean matching disk identity', async () => {
  const { openRenameSnapshot } = await import('../src/app/file-rename.mjs');
  const item = { key: 'a', file: { key: 'a', revision: 'rev' } };
  const p = { key: 'a', revision: 'rev', registered: true };
  assert.equal(openRenameSnapshot(p, [item], () => false), item);
  assert.throws(() => openRenameSnapshot(p, [item], () => true), /未保存/);
  assert.throws(() => openRenameSnapshot({ ...p, revision: 'new' }, [item], () => false));
  assert.throws(() => openRenameSnapshot(p, [], () => false));
  assert.equal(openRenameSnapshot({ ...p, registered: false }, [], () => false), null);
});
test('renaming an open document preserves history, baseline and right pane state', async () => {
  const { applyRenamedIdentity } = await import('../src/app/file-rename.mjs');
  const history = { current: { markdown: 'text', caret: 3 } };
  const item = { key: 'a', name: 'a.md', history, savedText: 'text', mode: 'source',
    file: { key: 'a', name: 'a.md', path: 'C:/root/dir/a.md', id: 'dir/a.md',
      root: 'C:/root', directory: 'C:/root/dir', revision: 'rev', encoding: 'utf-8', bom: true } };
  const view = { caret: 5, scrollTop: 9 };
  const secondary = { key: 'a', states: new Map([['a', view], ['other', {}]]) };
  applyRenamedIdentity(item, { key: 'b', oldKey: 'a', name: 'b.md', path: 'C:/root/dir/b.md', revision: 'rev' }, secondary);
  assert.equal(item.key, 'b');
  assert.equal(item.history, history);
  assert.equal(item.savedText, 'text');
  assert.equal(item.mode, 'source');
  assert.equal(item.file.id, 'dir/b.md');
  assert.equal(item.file.bom, true);
  assert.equal(item.file.revision, 'rev');
  assert.equal(secondary.key, 'b');
  assert.equal(secondary.states.get('b'), view);
  assert.equal(secondary.states.has('a'), false);
  assert.equal(secondary.states.has('other'), true);
});

test('asset-aware rename previews first and never uses ordinary rename', async () => {
  const plans = [], commits = [];
  const f = await fixture(async () => ({ name: 'a.md', revision: 'rev', key: 'a', registered: false, requiresAssets: true }),
    async () => assert.fail('ordinary rename must not run'), {
      previewAssets: async req => { plans.push(req); return {name:req.name,folder:'b.assets',images:1,references:2,planId:'p'}; },
      renameAssets: async req => { commits.push(req); return {renamed:true}; },
    });
  await f.api.open(root);
  f.input.value = 'b.md';
  await f.form.onsubmit(event);
  assert.equal(plans.length,1); assert.equal(commits.length,0);
  assert.equal(plans[0].documentKey,'a'); assert.equal(plans[0].registered,false);
  f.input.value = 'c.md'; f.input.oninput();
  await f.form.onsubmit(event);
  assert.equal(plans.length,2); assert.equal(commits.length,0);
  await f.form.onsubmit(event);
  assert.equal(commits.length,1);
  assert.equal(commits[0].planId,'p');
  assert.equal(commits[0].name,'c.md');
  assert.equal(f.dialog.open,false);
});
test('asset preflight failure never falls back to ordinary rename', async () => {
  const f = await fixture(async () => ({ name:'a.md',revision:'r',key:'a',requiresAssets:true }),
    async () => assert.fail('unsafe fallback'), { previewAssets: async () => {throw new Error('missing asset');}, renameAssets: async () => assert.fail('unconfirmed') });
  await f.api.open(root); f.input.value = 'b.md'; await f.form.onsubmit(event);
  assert.equal(f.error.textContent,'missing asset'); assert.equal(f.dialog.open,true);
});

test('move uses a root-relative destination and retains filename', async () => {
  const calls = [], destination = { focus() {} }, destinationRow = {};
  const f = await fixture(async () => ({ name:'a.md', revision:'r', canMove:true }),
    async req => { calls.push(req); return { moved:true }; }, {destination,destinationRow});
  await f.api.open(root, true);
  assert.equal(f.input.disabled,true);
  assert.equal(destinationRow.hidden,false);
  destination.value='.';
  await f.form.onsubmit(event);
  assert.deepEqual(calls,[{...root,name:'a.md',revision:'r',targetDirectory:''}]);
});
test('move refuses documents with path dependencies before execution', async () => {
  const f = await fixture(async () => ({name:'a.md',revision:'r',canMove:false,requiresAssets:false}),
    async () => assert.fail('unsafe move'), {destination:{focus(){}},destinationRow:{}});
  await f.api.open(root,true);
  assert.equal(f.submit.disabled,true);
  await f.form.onsubmit(event);
  assert.match(f.error.textContent,/跨目录移动/);
});
test('moved identity adopts target root and directory while retaining history', async () => {
  const {applyRenamedIdentity} = await import('../src/app/file-rename.mjs');
  const history={current:{markdown:'text'}};
  const item={key:'a',history,file:{id:'a.md',root:'C:/old',directory:'C:/old'}};
  applyRenamedIdentity(item,{key:'b',name:'a.md',path:'C:/root/sub/a.md',id:'sub/a.md',root:'C:/root',directory:'C:/root/sub',revision:'r',moved:true});
  assert.equal(item.history,history); assert.equal(item.file.id,'sub/a.md');
  assert.equal(item.file.root,'C:/root'); assert.equal(item.file.directory,'C:/root/sub');
});

test('asset move requires destination-specific preview and never falls back to plain move', async () => {
  const previews=[], commits=[], destination={focus(){}};
  const f=await fixture(async()=>({name:'a.md',revision:'r',key:'a',registered:true,canMove:false,requiresAssets:true}),
    async()=>assert.fail('plain move forbidden'), {destination,destinationRow:{},
      previewAssets:async req=>{previews.push(req);return {name:req.name,targetDirectory:req.targetDirectory,folder:'a.assets',images:1,references:1,planId:'p'+previews.length};},
      renameAssets:async req=>{commits.push(req);return {renamed:true,moved:true};}});
  await f.api.open(root,true);
  destination.value='sub';
  await f.form.onsubmit(event);
  assert.equal(previews.length,1); assert.equal(commits.length,0);
  destination.value='other'; destination.oninput();
  await f.form.onsubmit(event);
  assert.equal(previews.length,2); assert.equal(commits.length,0);
  await f.form.onsubmit(event);
  assert.equal(commits.length,1); assert.equal(commits[0].targetDirectory,'other');
  assert.equal(commits[0].planId,'p2'); assert.equal(commits[0].name,'a.md');
});

test('rename blocks confirmation until advisory scan completes and risk is acknowledged', async () => {
  let release;
  const ack = {}, report = {}, row = {}, calls=[];
  const f=await fixture(async()=>({name:'a.md',revision:'r'}),async req=>{calls.push(req);return {id:'b.md'};},
    {inspectImpact:()=>new Promise(resolve=>{release=resolve;}),impactAck:ack,impactReport:report,impactRow:row});
  const opening=f.api.open(root);
  await Promise.resolve(); await Promise.resolve();
  await f.form.onsubmit(event);
  assert.equal(calls.length,0);
  release({text:'b.md references a.md',requiresAck:true});
  await opening;
  assert.equal(f.submit.disabled,true);assert.equal(row.hidden,false);
  await f.form.onsubmit(event);assert.equal(calls.length,0);
  ack.checked=true;ack.onchange();
  assert.equal(f.submit.disabled,false);
  f.input.value='b.md';await f.form.onsubmit(event);assert.equal(calls.length,1);
});

test('link-only move requires preview and confirmation but same-directory rename stays native', async () => {
  const previews=[], commits=[], direct=[], destination={focus(){}};
  const f=await fixture(async()=>({name:'a.md',revision:'r',key:'a',registered:false,canMove:false,requiresAssets:false,requiresLinkRewrite:true}),
    async req=>{direct.push(req);return {id:'b.md'};}, {destination,destinationRow:{},
      previewAssets:async req=>{previews.push(req);return {name:req.name,targetDirectory:req.targetDirectory,folder:'',images:0,references:0,linkReferences:1,planId:'p'};},
      renameAssets:async req=>{commits.push(req);return {renamed:true,moved:true};}});
  await f.api.open(root,true);
  destination.value='sub';
  await f.form.onsubmit(event);
  assert.equal(previews.length,1);assert.equal(commits.length,0);
  assert.match(f.error.textContent,/普通链接 1 处/);
  await f.form.onsubmit(event);
  assert.equal(commits.length,1);assert.equal(direct.length,0);
  await f.api.open(root); f.input.value='b.md'; await f.form.onsubmit(event);
  assert.equal(direct.length,1);
});

test('move confirmation freezes destination across async recovery flush',async()=>{
  let release;
  const destination={focus(){}}, calls=[];
  const f=await fixture(async()=>({name:'a.md',revision:'r',canMove:true}),async req=>{calls.push(req);return {moved:true};},
    {destination,destinationRow:{},beforeRename:()=>new Promise(resolve=>{release=resolve;})});
  await f.api.open(root,true); destination.value='first';
  const pending=f.form.onsubmit(event);
  await Promise.resolve(); destination.value='other'; release({});
  await pending; assert.equal(calls.length,0);
  assert.match(f.error.textContent,/状态已变化/);
  assert.equal(f.dialog.open,true);
});
