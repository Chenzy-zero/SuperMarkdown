// Build a portable fragment from the selection only. Never mutate Vditor's DOM.
const allowed = new Set('p div h1 h2 h3 h4 h5 h6 strong b em i u s del sub sup br hr a code pre blockquote ul ol li table thead tbody tfoot tr th td'.split(' '));
const skip = new Set(['script', 'style', 'iframe', 'object', 'svg', 'button', 'input', 'template']);

function appendClean(parent, node) {
  const doc = parent.ownerDocument;
  if (node.nodeType === 3) {
    parent.append(node.data.replace(/\u200b/g, ''));
    return;
  }
  const tag = node.localName;
  if (!tag || skip.has(tag) || node.hidden || node.style?.display === 'none') return;
  if (tag === 'img') {
    const source = node.style.content.match(/^url\(["']?(data:image\/(?:png|jpeg|gif|webp);base64,[\w+/=]+)["']?\)$/i)?.[1];
    if (source) {
      const image = doc.createElement('img');
      image.alt = node.alt;
      image.src = source;
      parent.append(image);
    } else parent.append(node.alt);
    return;
  }
  const out = allowed.has(tag) ? doc.createElement(tag) : parent;
  if (tag === 'a') {
    const href = node.getAttribute('href') || '';
    if (/^(https?:\/\/|mailto:|#)/i.test(href) && !/[\x00-\x1f]/.test(href)) out.setAttribute('href', href);
  }
  if (tag === 'ol' && node.hasAttribute('start')) out.start = node.start;
  if (tag === 'table') out.style.borderCollapse = 'collapse';
  if (tag === 'th' || tag === 'td') {
    const align = node.style.textAlign || node.getAttribute('align');
    if (['left','center','right'].includes(align)) out.style.textAlign = align;
    out.style.border = '1px solid #bbb';
    out.style.padding = '4px 8px';
    if (tag === 'th') out.style.fontWeight = 'bold';
    if (node.colSpan > 1) out.colSpan = node.colSpan;
    if (node.rowSpan > 1) out.rowSpan = node.rowSpan;
  }
  for (const child of node.childNodes) appendClean(out, child);
  if (out !== parent) parent.append(out);
}

export function richSelection(root, range, plain) {
  if (range.collapsed || !root.contains(range.commonAncestorContainer)) return null;
  let fragment = range.cloneContents();
  let ancestor = range.commonAncestorContainer;
  if (ancestor.nodeType === 3) ancestor = ancestor.parentElement;
  // cloneContents omits shared ancestors, including the table for a selection across cells.
  while (ancestor && ancestor !== root) {
    const wrapper = ancestor.cloneNode(false);
    wrapper.append(fragment);
    fragment = wrapper;
    ancestor = ancestor.parentElement;
  }
  const container = root.ownerDocument.createElement('div');
  if (fragment.nodeType === 11) {
    for (const child of fragment.childNodes) appendClean(container, child);
  } else appendClean(container, fragment);
  if (!container.innerHTML) return null;
  const table = container.querySelector('table');
  if (table && container.querySelectorAll('table').length === 1 && table.rows.length) {
    const rest = container.cloneNode(true);
    rest.querySelector('table').remove();
    if (!rest.textContent.trim() && !rest.querySelector('img')) {
      plain = Array.from(table.rows, row => Array.from(row.cells, cell =>
        cell.textContent.replace(/[\r\n\t]+/g, ' ')).join('\t')).join('\r\n');
    }
  }
  return { html: container.innerHTML, plain };
}

export function bindRichCopy(root) {
  root.addEventListener('copy', event => {
    if (!event.clipboardData || event.target.closest?.('input,textarea,[role="textbox"]:not([contenteditable])')) return;
    const selection = root.ownerDocument.getSelection();
    if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return;
    const result = richSelection(root, selection.getRangeAt(0), selection.toString());
    if (!result) return;
    event.clipboardData.setData('text/plain', result.plain);
    event.clipboardData.setData('text/html', result.html);
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
}
