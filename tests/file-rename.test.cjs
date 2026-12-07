const test = require('node:test');
const assert = require('node:assert/strict');

async function fixture(prepare, rename) {
  const { bindFileRename } = await import('../src/app/file-rename.mjs');
  const handlers = {};
  const dialog = { open: false, addEventListener: (name, cb) => { handlers[name] = cb; },
    showModal() { this.open = true; }, close() { this.open = false; handlers.close(); } };
  const submit = {}, input = { focus() {}, select() {} }, error = {}, cancel = {};
  const form = { querySelector: () => submit }, successes = [];
  const api = bindFileRename({ dialog, form, input, error, cancel, prepare, rename,
    canStart: () => !dialog.open, onSuccess: async (...args) => { successes.push(args); } });
  return { api, dialog, form, submit, input, error, cancel, successes, handlers };
}
const root = { id: 'folder/a.md', root: 'C:/test' };
const event = { preventDefault() {} };
test('rename submits the original scope, file ID and revision, then refreshes only that scope', async () => {
  const calls = [];
  const f = await fixture(async () => ({ name: 'a.md', revision: 'rev' }),
    async request => { calls.push(request); return 'folder/中文.md'; });
  await f.api.open(root);
  f.input.value = '中文.md';
  await f.form.onsubmit(event);
  assert.deepEqual(calls, [{ ...root, name: '中文.md', revision: 'rev' }]);
  assert.deepEqual(f.successes, [['folder/中文.md', root.root]]);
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
