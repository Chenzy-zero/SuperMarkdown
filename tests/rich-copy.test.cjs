const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');

test('可视复制保留富文本结构并移除编辑器属性和活动内容', async () => {
  const { richSelection } = await import('../src/app/rich-copy.mjs');
  const doc = new JSDOM('<main><h2 id="private">标题</h2><ul><li><strong>内容</strong></li></ul><a href="https://example.org" onclick="bad()">链接</a><script>bad()</script></main>').window.document;
  const root = doc.querySelector('main');
  const before = root.innerHTML;
  const range = doc.createRange();
  range.selectNodeContents(root);
  const result = richSelection(root, range, '标题 内容 链接');
  assert.equal(result.html, '<h2>标题</h2><ul><li><strong>内容</strong></li></ul><a href="https://example.org">链接</a>');
  assert.equal(root.innerHTML, before);
  range.collapse(true);
  assert.equal(richSelection(root, range, ''), null);
});

test('跨表格单元格复制保留表头、空格、空单元格和制表符回退', async () => {
  const { bindRichCopy } = await import('../src/app/rich-copy.mjs');
  const { window } = new JSDOM('<main><table><thead><tr><th>列一</th><th>列二</th></tr></thead><tbody><tr><td></td><td align="right">A B</td></tr></tbody></table></main>');
  const doc = window.document;
  const root = doc.querySelector('main');
  const range = doc.createRange();
  range.setStart(doc.querySelector('th').firstChild, 0);
  range.setEnd(doc.querySelector('td:last-child').firstChild, 3);
  window.getSelection().addRange(range);
  bindRichCopy(root);
  const formats = new Map();
  const event = new window.Event('copy', { bubbles:true, cancelable:true });
  Object.defineProperty(event, 'clipboardData', { value: { setData: (k,v) => formats.set(k,v) } });
  root.dispatchEvent(event);
  assert.ok(event.defaultPrevented);
  assert.equal(formats.get('text/plain'), '列一\t列二\r\n\tA B');
  const copy = JSDOM.fragment(formats.get('text/html'));
  assert.equal(copy.querySelectorAll('th').length, 2);
  assert.equal(copy.querySelectorAll('td').length, 2);
  assert.equal(copy.querySelector('td:last-child').style.textAlign, 'right');
});
