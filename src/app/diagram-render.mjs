let loading;
function loadMermaid() {
  if (globalThis.mermaid) return Promise.resolve(globalThis.mermaid);
  if (!loading) {
    const source = document.head.querySelector('meta[name="mermaid-script"]').content;
    loading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = source;
      script.onload = () => {
        if (globalThis.mermaid) resolve(globalThis.mermaid);
        else reject(new Error('本地图表组件初始化失败。'));
      };
      script.onerror = () => reject(new Error('本地图表组件加载失败。'));
      document.head.append(script);
    }).catch(error => {
      loading = undefined;
      throw error;
    });
  }
  return loading;
}

let sequence = 0;
let queue = Promise.resolve();
export function isSafeMermaidSource(source) {
  // Configuration overrides and click callbacks are intentionally unsupported.
  return typeof source === 'string' && source.length <= 24000
    && !/%%\s*\{|^\s*---(?:\s|$)|^\s*click\s/im.test(source);
}

export function renderMermaid(source, library = globalThis.mermaid) {
  if (!isSafeMermaidSource(source)) return Promise.reject(new Error('Unsupported Mermaid source'));
  const work = queue.then(async () => {
    library ??= await loadMermaid();
    library.initialize({ startOnLoad: false, securityLevel: 'strict', htmlLabels: false,
      flowchart: { htmlLabels: false }, maxTextSize: 24000, maxEdges: 500,
      suppressErrorRendering: true });
    const { svg } = await library.render('sm-diagram-' + (++sequence), source);
    // Only image-context SVG is exposed; no SVG markup or callback is attached to the editor.
    if (typeof svg !== 'string' || !svg.startsWith('<svg') || svg.length > 2_000_000) throw new Error('Invalid diagram');
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  });
  queue = work.catch(() => {});
  return work;
}

const pending = new WeakSet();
const failed = new WeakMap();
export function hydrateDiagrams(root, isCurrent = () => true) {
  if (!root) return;
  for (const code of [...root.querySelectorAll('code.language-mermaid')].slice(0, 32)) {
    const block = code.closest('.vditor-wysiwyg__block');
    const original = code.closest('pre');
    if (!block || !original || pending.has(code) || failed.get(code) === code.textContent || block.querySelector('.sm-mermaid-preview')) continue;
    const source = code.textContent;
    pending.add(code);
    renderMermaid(source).then(url => {
      if (!isCurrent() || !root.contains(code) || code.textContent !== source) return;
      const preview = root.ownerDocument.createElement('pre');
      preview.className = 'vditor-wysiwyg__preview sm-mermaid-preview';
      preview.dataset.render = '2';
      preview.setAttribute('contenteditable', 'false');
      const img = root.ownerDocument.createElement('img');
      img.alt = 'Mermaid'; img.src = url;
      // Vditor/Lute ignores its preview node when serializing the source.
      img.addEventListener('load', () => { if (preview.isConnected) original.style.display = 'none'; }, { once: true });
      preview.append(img); block.append(preview);
    }).catch(() => { failed.set(code, source); code.title = 'Mermaid: invalid or unsupported diagram'; })
      .finally(() => pending.delete(code));
  }
}
