const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

test('空白启动不加载 Mermaid，首次并发请求共用一个本地脚本', async () => {
  const { renderMermaid } = await import('../src/app/diagram-render.mjs');
  const html = fs.readFileSync(require.resolve('../src/app/index.html'), 'utf8');
  const dom = new JSDOM(html);
  const doc = dom.window.document;
  assert.equal(doc.querySelectorAll('script[src*="mermaid"]').length, 0);
  const append = doc.head.append.bind(doc.head);
  doc.head.append = script => {
    append(script);
    globalThis.mermaid = { initialize() {}, render: async () => ({svg:'<svg></svg>'}) };
    script.onload();
  };
  globalThis.document = doc;
  try {
    await Promise.all([renderMermaid('graph TD; A-->B'), renderMermaid('graph TD; B-->C')]);
    assert.equal(doc.querySelectorAll('script[src*="mermaid.min.js"]').length, 1);
  } finally {
    delete globalThis.document;
    delete globalThis.mermaid;
    dom.window.close();
  }
});
