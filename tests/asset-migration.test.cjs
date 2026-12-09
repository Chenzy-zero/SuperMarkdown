const test = require('node:test');
const assert = require('node:assert/strict');
async function fixture(renameMode = false) {
  const { bindAssetMigration } = await import('../src/app/asset-migration.mjs');
  const submit = {}, input = { focus() {}, select() {} }, report = {}, cancel = {};
  const dialog = { open:false, addEventListener() {}, showModal(){this.open=true}, close(){this.open=false} };
  const form = { querySelector: () => submit };
  const previews = [], copies = [], renames = [];
  const api = bindAssetMigration({ dialog, form, input, report, cancel,
    preview: async req => { previews.push(req); return { name:req.name, folder:'b.assets', images:1, references:2, bytes:100, planId:'token' }; },
    copy: async req => { copies.push(req); return req.name; }, rename: async req => { renames.push(req); return { renamed:true }; }, onSuccess: async () => {} });
  api.open({documentKey:'key',revision:'rev',openKeys:[],rename:renameMode},'b.md');
  return {dialog, form, input, report, cancel, submit, previews, copies, renames};
}
const event = {preventDefault(){}};
test('migration needs explicit preview and second confirmation',async()=>{
  const f = await fixture();
  await f.form.onsubmit(event);
  assert.equal(f.previews.length,1); assert.equal(f.copies.length,0);
  await f.form.onsubmit(event);
  assert.equal(f.copies.length,1); assert.equal(f.copies[0].planId,'token'); assert.equal(f.dialog.open,false);
});
test('changing target invalidates preview; cancellation never copies',async()=>{
  const f = await fixture();
  await f.form.onsubmit(event);
  f.input.value='c.md'; f.input.oninput();
  await f.form.onsubmit(event);
  assert.equal(f.previews.length,2); assert.equal(f.copies.length,0);
  f.cancel.onclick(); await f.form.onsubmit(event);
  assert.equal(f.copies.length,0);
});

test('rename uses separate confirmation and discloses backup and history reset',async()=>{
  const f = await fixture(true);
  await f.form.onsubmit(event);
  assert.equal(f.previews[0].rename,true);
  assert.match(f.report.textContent,/备份目录/);
  assert.match(f.report.textContent,/历史将重新开始/);
  assert.equal(f.renames.length,0);
  await f.form.onsubmit(event);
  assert.equal(f.copies.length,0);
  assert.equal(f.renames.length,1);
  assert.equal(f.renames[0].planId,'token');
  assert.equal(f.dialog.open,false);
});
