const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const path = require('node:path');
require(path.join(path.dirname(require.resolve('vditor')), 'js/lute/lute.min.js'));
const lute = global.Lute.New();

test('collect actual parsed image references, not fenced Markdown examples', async () => {
  const { collectImageReferences } = await import('../src/app/asset-audit.mjs');
  const doc = new JSDOM('').window.document;
  const text = '![one](a.assets/a.png)\n\n![again](a.assets/a.png)\n\n![ref][p]\n\n[p]: a.assets/b.png\n\n```md\n![not](a.assets/c.png)\n```';
  const refs = collectImageReferences(text, value => lute.Md2HTML(value), doc);
  assert.deepEqual(refs.paths, ['a.assets/a.png', 'a.assets/b.png']);
  assert.equal(refs.truncated, false);
  assert.equal(doc.querySelectorAll('img').length, 0);
});
test('deduplicate and bound references without injecting nodes', async () => {
  const { collectImageReferences } = await import('../src/app/asset-audit.mjs');
  const doc = new JSDOM('').window.document;
  const html = Array.from({length: 260}, (_, i) => '<img src="x' + i + '">').join('') + '<img src="' + 'a'.repeat(2050) + '">';
  const refs = collectImageReferences('', () => html, doc);
  assert.equal(refs.paths.length, 256);
  assert.equal(refs.truncated, true);
  assert.equal(doc.querySelectorAll('img').length, 0);
});
test('report clearly distinguishes missing from unchecked and never claims an orphan', async () => {
  const { formatAssetAudit } = await import('../src/app/asset-audit.mjs');
  const text = formatAssetAudit({folder:'a.assets',folderExists:true,truncated:true,
    files:[{name:'unknown.txt',status:'unknown'}],
    references:[{path:'missing.png',status:'missing'},{path:'unchecked.png',status:'not_checked'}]});
  assert.match(text,/未找到对应文件/);
  assert.match(text,/扫描上限内未确认/);
  assert.match(text,/结果不完整/);
  assert.match(text,/不是孤儿资源清单/);
});
