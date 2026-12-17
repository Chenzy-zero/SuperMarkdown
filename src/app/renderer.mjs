import { hydrateDiagrams, renderMermaid } from './diagram-render.mjs';
import './tauri-bridge.mjs';
import { bindRichCopy } from './rich-copy.mjs';
import { buildStandaloneHtml } from './html-export.mjs';
import { collectImageReferences, formatAssetAudit } from './asset-audit.mjs';
import { collectWorkspaceReferences, formatWorkspaceReferences, summarizeOperationImpact, unavailableOperationImpact } from './reference-audit.mjs';
import { bindAssetMigration } from './asset-migration.mjs';
import { bindPrintPreview } from './print-preview.mjs';
import { bindRecentHistory } from './recent-history.mjs';
import { captureSession, restoreNamedSession, planRestoredLayout } from './session-snapshot.mjs';
import { bindEncodingMenu } from './encoding-menu.mjs';
import { bindComparison } from './comparison.mjs';
import { bindFindPanel } from './find-panel.mjs';
import { documentStats } from './document-stats.mjs';
import { icon } from './icons.mjs';
import { bindWorkbench } from './workbench.mjs';
import { DocumentHistory } from './history.mjs';
import { sample, compatibility, suggestedScale } from './samples.mjs';
import { preserveProtectedBlocks, protectedBlocks } from './protected-blocks.mjs';
import { preserveUnchangedTables } from './markdown-tables.mjs';
import { visualCaretToSource, sourceCaretToVisual, renderedSelectionPrefix, visualDropCaretToSource } from './markdown-caret.mjs';
import { SecondaryPane } from './secondary-pane.mjs';
import { bindToolbarTooltip } from './toolbar-tooltip.mjs';
import { bindPaneDivider } from './pane-divider.mjs';
import { bindFileDrop } from './file-drop.mjs';
import { hydrateManagedImages, insertImageReferences } from './image-assets.mjs';
import { bindImagePaste, imageClipboardBytes } from './image-paste.mjs';
import { ActiveFolderFollower } from './active-folder.mjs';
import { applyRenamedIdentity, bindFileRename, openRenameSnapshot } from './file-rename.mjs';
window.runPrototypeUXChecks = async (...args) => (await import('./ux-checks.mjs')).runUXChecks(...args);
window.runPrototypeWorkspaceChecks = async (...args) => (await import('./workspace-checks.mjs')).runWorkspaceChecks(...args);
window.runPrototypeLayoutChecks = async (...args) => (await import('./layout-checks.mjs')).runLayoutChecks(...args);
window.runStorageChecks = async () => {
  const { runStorageChecks } = await import('./storage-checks.mjs');
  const scope = rootFolder?.path;
  return runStorageChecks({ current: focusedDoc, documents: () => documents, isDirty, setLayout, saveDocument, closeDocuments,
    openWorkspaceFile: id => openWorkspaceFile(id, 'left', scope), flushRecovery, restoreDrafts, scanExternalFiles });
};

const $ = id => document.getElementById(id);
performance.mark('sm-modules-ready');
const startup = unwrap(await window.workspaceFiles.startup());
performance.mark('sm-startup-data');
function createDocument(name, content, kind = 'markdown', key = `demo:${name}`, file = null) {
  return {
    name, kind, key, file, mode: kind === 'markdown' ? 'visual' : 'text',
    history: new DocumentHistory(content), savedText: content,
    lineEnding: content.includes('\r\n') && !/(?<!\r)\n/.test(content) ? '\r\n' : '\n',
  };
}
const documents = startup.verify ? [
  createDocument('开始写作.md', sample),
  createDocument('内容保留样本.md', compatibility),
  createDocument('长文样本.md', suggestedScale),
] : [];
let activeIndex = documents.length ? 0 : -1;
let mode = 'visual';
let richDirty = false;
let sourceDirty = false;
let rootFolder = null;
let openRequest = 0, pendingOpens = 0;
let loading = false;
let composing = false;
let engine;
let linkAnchor = null;
let linkPoint = null;
let linkSequence = 0;
let closingTabs = false;
let closingCompletion = Promise.resolve();
let resolveCloseDialog = null;
let resolveConflict = null;
let recoveryReady = !startup.drafts.length && !startup.recoveryError;
let recoveryTimer = null, lastRecovery = null, recoveryFailure = startup.recoveryError || '';
let recoveryWrites = Promise.resolve();
let scanning = false;
let incomingReady = false, incomingBusy = false, incomingScheduled = false;
let startupFinishing = false;
let secondary = null;
let activePane = 'left';
let layout = 'single';
let newFileDirectory = '';
let newFileRoot = null;
const droppedRequests = [];
// Bind each OS drop to its target before any asynchronous queue read/import.
const nativeDropTargets = new Map();
let lastDropTarget = null;
let newFileSide = 'left';
const source = $('source');
SuperMarkdownCode.attach(source);
SuperMarkdownCode.attach($('right-source'));
let workbench, encodingMenu, comparison, findPanel, recentHistory;
const doc = () => documents[activeIndex];
const focusedDoc = () => activePane === 'right' ? secondary?.document : doc();
const richRoot = () => document.querySelector('.vditor-wysiwyg > .vditor-reset');
let imageHydrationPending = false;
function hydrateVisibleImages() {
  if (imageHydrationPending) return;
  imageHydrationPending = true;
  queueMicrotask(() => {
    imageHydrationPending = false;
    const load = request => window.workspaceFiles.readImageAsset(request);
    const readLocal = window.workspaceFiles?.readExportImage;
    if (mode === 'visual' && doc()) {
      const key = doc().file?.key;
      hydrateDiagrams(richRoot(), () => mode === 'visual' && doc()?.file?.key === key);
      hydrateManagedImages(richRoot(), key, load, showError,
        () => mode === 'visual' && doc()?.file?.key === key, readLocal).catch(showError);
    }
    if (secondary?.initialized && secondary?.mode === 'visual' && secondary.document) {
      const key = secondary.document.file?.key;
      hydrateDiagrams(secondary.root, () => secondary?.mode === 'visual' && secondary?.document?.file?.key === key);
      hydrateManagedImages(secondary.root, key, load, showError,
        () => secondary?.mode === 'visual' && secondary?.document?.file?.key === key, readLocal).catch(showError);
    }
  });
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let resolveReady;
window.prototypeReady = new Promise(resolve => { resolveReady = resolve; });
window.prototypeReady.then(() => {
  const ready = performance.now();
  const ipc = performance.getEntriesByName('sm-ipc-start')[0]?.startTime;
  const elapsed = startup.nativeStartMs + ready - ipc;
  const paint = performance.getEntriesByName('first-contentful-paint')[0]?.startTime;
  const metrics = [
    ['进程到启动请求', startup.nativeStartMs],
    ['草稿和偏好读取', startup.recoveryMs],
    ['页面首屏', paint],
    ['页面到可交互', ready],
    ['进程到可交互（估算）', elapsed],
  ];
  $('status').title = metrics.filter(([, ms]) => Number.isFinite(ms))
    .map(([label, ms]) => label + ' ' + Math.round(ms) + ' ms').join(' · ');
});

function unwrap(result) {
  if (result?.error) throw Object.assign(new Error(result.error), { code: result.code });
  return result;
}

function showError(error) { $('status').textContent = error.message || '暂时无法打开该文件。'; }

function activeFolderTarget() {
  const item = focusedDoc();
  return { identity: `${activePane}:${item?.key || ''}:${item?.file?.path || ''}`, key: item?.file?.key, directory: item?.file?.directory };
}
const folderFollower = new ActiveFolderFollower({
  current: activeFolderTarget, root: () => rootFolder?.path,
  load: key => window.workspaceFiles.activeFolder(key).then(unwrap),
  align: (target, directory) => {
    const item = focusedDoc();
    if (item?.file?.key === target.key) item.file = { ...item.file, directory, root: directory, id: item.file.name };
  },
  apply: folder => applyFolder(folder, { reveal: false }), onError: showError,
});

function focusPane(side) {
  if (side === activePane) { if(incomingReady) folderFollower.follow(true); return; }
  if (activePane === 'right') secondary?.capture(); else capture();
  activePane = side;
  focusedDoc()?.history.closeGroup();
  updateUI();
}

function syncSecondary() {
  if (!secondary) return;
  if (layout === 'sync') {
    const key = doc()?.key || null;
    if (secondary.key !== key || secondary.mode !== 'source') secondary.bind(key, 'source');
    else secondary.refresh();
  } else if (layout === 'files') secondary.refresh();
}

function setLayout(next, { autoPick = true } = {}) {
  capture(); secondary?.capture();
  const selected = focusedDoc() || doc();
  if (next === 'sync' && selected?.kind !== 'markdown') {
    $('layout-mode').value = layout; showError(new Error('预览与源码同步布局适用于 Markdown 文档。')); return;
  }
  const previous = layout;
  layout = next; $('layout-mode').value = next; $('editors').dataset.layout = next;
  $('right-pane').hidden = next === 'single';
  $('left-pane').querySelector('.pane-heading').hidden = next === 'single';
  if (next === 'sync') {
    activeIndex = documents.indexOf(selected); mode = 'visual'; selected.mode = 'visual';
    activePane = 'left'; secondary?.bind(selected.key, 'source');
  } else if (next === 'single') {
    if (!doc() && selected) activeIndex = documents.indexOf(selected);
    activePane = 'left'; mode = doc()?.mode || 'visual'; secondary?.bind(null);
  } else {
    if (previous === 'sync') secondary?.bind(null);
    if (autoPick && !secondary?.document) {
      const other = documents.find(item => item.key !== doc()?.key);
      secondary?.bind(other?.key || null);
    }
  }
  render({ focus: false });
}

function moveFileRight(key) {
  capture(); secondary?.capture();
  const item = documents.find(entry => entry.key === key);
  if (!item) return;
  setLayout('files', { autoPick: false });
  secondary?.bind(key);
  if (doc()?.key === key) {
    activeIndex = documents.findIndex(entry => entry.key !== key);
    mode = doc()?.mode || 'visual';
    render({ focus: false });
  }
  focusPane('right'); secondary?.focus(); updateUI();
}

function promptNewMarkdown(directoryId = '', scope = rootFolder?.path) {
  if (!rootFolder) { showError(new Error('请先打开工作文件夹。')); return; }
  newFileDirectory = directoryId; newFileSide = activePane; newFileRoot = scope;
  $('new-file-title').textContent = `新建 Markdown · ${directoryId || rootFolder.name}`;
  $('new-file-name').value = '未命名.md'; $('new-file-error').textContent = '';
  $('new-file-dialog').showModal(); $('new-file-name').focus(); $('new-file-name').select();
}

async function revealTreeEntry(id) {
  const parts = id.split('/').slice(0, -1);
  for (let i = 0; i < parts.length; i++) {
    const directoryId = parts.slice(0, i + 1).join('/');
    const details = [...$('file-tree').querySelectorAll('details')].find(node => node.dataset.directoryId === directoryId);
    if (!details) break;
    details.open = true; await details.loadChildren?.();
  }
}

function showFileMenu(event, entry) {
  event.preventDefault(); event.stopPropagation(); $('tab-menu').hidden = true;
  const directoryId = entry.type === 'directory' ? entry.id : entry.id.split('/').slice(0, -1).join('/');
  const actions = entry.type === 'file' ? [
    ['打开', () => openWorkspaceFile(entry.id, 'left', entry.root)],
    ['在右侧打开', () => openWorkspaceFile(entry.id, 'right', entry.root)],
  ] : [];
  if (entry.type === 'file' && typeof window.workspaceFiles.prepareFileRename === 'function') {
    actions.push(['重命名…', () => fileRename.open({ id: entry.id, root: entry.root || rootFolder?.path })],
      ['移动到目录…', () => fileRename.open({ id: entry.id, root: entry.root || rootFolder?.path }, true)]);
  }
  if (typeof window.workspaceFiles.recycleDocument === 'function') {
    if (entry.type === 'file') actions.push(['移入回收站…', () => openRecycle({id:entry.id, root:entry.root || rootFolder?.path})]);
    actions.push(['工作区回收站…', () => openRecycle({root:entry.root || rootFolder?.path})]);
  }
  if (typeof window.workspaceFiles.referenceInventory === 'function') {
    if (entry.type === 'file') actions.push(['检查反向引用…', () => inspectWorkspaceReferences(entry.root || rootFolder?.path, entry.id)]);
    actions.push(['工作区引用检查…', () => inspectWorkspaceReferences(entry.root || rootFolder?.path)]);
  }
  actions.push(
    ['新建 Markdown 文件', () => promptNewMarkdown(directoryId, entry.root || rootFolder?.path)],
    ['复制完整路径', () => window.workspaceFiles.entryAction({ action: 'copy-path', id: entry.id, root: entry.root || rootFolder?.path }).then(unwrap)],
    ['在文件夹中显示', () => window.workspaceFiles.entryAction({ action: 'reveal', id: entry.id, root: entry.root || rootFolder?.path }).then(unwrap)],
    ['刷新目录', refreshFolder],
  );
  const menu = $('file-menu');
  menu.replaceChildren(...actions.map(([label, action]) => {
    const button = document.createElement('button'); button.textContent = label; button.setAttribute('role', 'menuitem');
    button.onclick = () => { menu.hidden = true; Promise.resolve(action()).catch(showError); };
    return button;
  }));
  menu.hidden = false;
  menu.style.left = `${Math.max(8, Math.min(event.clientX, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(event.clientY, innerHeight - menu.offsetHeight - 8))}px`;
  menu.querySelector('button').focus();
}

function clearLinkPreview() {
  linkSequence++; linkAnchor = null; linkPoint = null;
  $('link-target').hidden = true; $('link-target').textContent = '';
}

function positionLinkPreview() {
  const tooltip = $('link-target');
  if (tooltip.hidden || !linkPoint) return;
  const rect = tooltip.getBoundingClientRect();
  let left = linkPoint.x + 14;
  let top = linkPoint.y + 18;
  if (left + rect.width > innerWidth - 12) left = linkPoint.x - rect.width - 14;
  if (top + rect.height > innerHeight - 12) top = linkPoint.y - rect.height - 14;
  tooltip.style.left = `${Math.max(12, Math.min(left, innerWidth - rect.width - 12))}px`;
  tooltip.style.top = `${Math.max(12, Math.min(top, innerHeight - rect.height - 12))}px`;
}

async function previewLink(anchor, event, fromKey = doc()?.key) {
  const sameAnchor = linkAnchor === anchor;
  linkAnchor = anchor;
  const rect = anchor.getBoundingClientRect();
  linkPoint = event instanceof MouseEvent ? { x: event.clientX, y: event.clientY } : { x: rect.left, y: rect.bottom };
  if (sameAnchor) { positionLinkPreview(); return; }
  const request = { href: anchor.getAttribute('href'), fromKey };
  const sequence = ++linkSequence;
  $('link-target').hidden = true;
  try {
    const link = unwrap(await window.workspaceFiles.describeLink(request));
    if (sequence !== linkSequence) return;
    $('link-target').textContent = link.target;
    $('link-target').hidden = false;
    positionLinkPreview();
  } catch { if (sequence === linkSequence) clearLinkPreview(); }
}

function hideFloatingMenu(viewEngine = engine) {
  const wysiwyg = viewEngine?.vditor.wysiwyg;
  if (!wysiwyg) return;
  clearTimeout(wysiwyg.hlToolbarTimeoutId);
  wysiwyg.popover.style.display = 'none';
  wysiwyg.selectPopover.style.display = 'none';
}

function jumpToHeading(heading) {
  if (!heading) { showError(new Error('未找到链接指向的标题。')); return; }
  hideFloatingMenu();
  const root = richRoot();
  root.parentElement.classList.add('outline-navigation');
  root.scrollTop += heading.getBoundingClientRect().top - root.getBoundingClientRect().top - 64;
}

function jumpToFragment(fragment, side = 'left') {
  const item = side === 'right' ? secondary?.document : doc();
  if (!fragment || item?.kind !== 'markdown') return;
  if (side === 'right') secondary.setMode('visual');
  else if (mode !== 'visual') setMode('visual');
  const slug = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}_\s-]/gu, '').trim().replace(/\s+/g, '-');
  const root = side === 'right' ? secondary.root : richRoot();
  const heading = [...root.querySelectorAll('h1,h2,h3,h4,h5,h6')].find(node => node.id === fragment || slug(node.textContent) === fragment || node.textContent === fragment);
  if (side === 'right') secondary.jump(heading); else jumpToHeading(heading);
}

function acceptFile(file, side = 'left') {
  recentHistory?.record('file', file.key);
  let index = documents.findIndex(item => item.key === file.key);
  if (index < 0) {
    index = documents.length;
    documents.push(createDocument(file.name, file.content, file.kind, file.key, file));
  } else if (documents[index].file) {
    documents[index].file = { ...documents[index].file, root: file.root, id: file.id };
  }
  if (side === 'right') moveFileRight(file.key); else selectDocument(index, { forceLeft: true });
  return index;
}

function acceptExternal(result, side = 'left') {
  if (result.folder) applyFolder(result.folder, { reveal: false });
  if (result.file) acceptFile(result.file, side);
  if (result.error || result.folderError) showError(new Error(result.error || result.folderError));
}

function receiveOpenFiles(event) {
  const payload = event?.payload;
  if (payload?.dropId) {
    // Bound memory if the native queue is unavailable. Evicted batches fail
    // closed rather than selecting whatever document happens to be active.
    if (nativeDropTargets.size >= 128) nativeDropTargets.delete(nativeDropTargets.keys().next().value);
    nativeDropTargets.set(payload.dropId, {
      blocked: Boolean(document.querySelector('dialog[open]')),
      context: imageDropContext(payload.dropPosition),
      side: sideAtDrop(payload.dropPosition, 'left'),
    });
  }
  return drainOpenFiles();
}

async function drainOpenFiles() {
  incomingScheduled = true;
  if (!incomingReady || incomingBusy) return;
  // Native opens may contain old file metadata. Leave the native queue intact
  // until the rename dialog closes and its new document identity is applied.
  if (document.getElementById?.('rename-file-dialog')?.open || document.getElementById?.('asset-migration-dialog')?.open || document.getElementById?.('recycle-dialog')?.open) return;
  if (document.querySelector('dialog[open]')) {
    incomingBusy = true;
    incomingScheduled = false;
    try {
      const results = [...droppedRequests.splice(0), ...unwrap(await window.workspaceFiles.takeOpenFiles())];
      const deferred = [], tokens = [];
      let ignoredDrop = false;
      for (const result of results) {
        if (result.dropPosition) {
          ignoredDrop = true;
          nativeDropTargets.delete(result.dropId);
          if (result.image?.token) tokens.push(result.image.token);
        } else deferred.push(result);
      }
      droppedRequests.push(...deferred);
      if (tokens.length && typeof window.workspaceFiles?.discardDroppedImages === 'function') {
        unwrap(await window.workspaceFiles.discardDroppedImages(tokens));
      }
      if (ignoredDrop && !lastDropTarget) {
        showError(new Error('请先关闭当前对话框，再拖入文件。'));
      }
      lastDropTarget = null;
    } catch (error) { showError(error); }
    finally {
      incomingBusy = false;
      if (!document.querySelector('dialog[open]') && (incomingScheduled || droppedRequests.length)) {
        queueMicrotask(drainOpenFiles);
      }
    }
    return;
  }
  incomingBusy = true;
  try {
    do {
      incomingScheduled = false;
      let results = [...droppedRequests.splice(0), ...unwrap(await window.workspaceFiles.takeOpenFiles())];
      {
        const isBlocked = result => nativeDropTargets.get(result.dropId)?.blocked;
        const blocked = results.filter(isBlocked);
        const tokens = blocked.map(result => result.image?.token).filter(Boolean);
        results = results.filter(result => !isBlocked(result));
        for (const result of blocked) nativeDropTargets.delete(result.dropId);
        if (tokens.length && typeof window.workspaceFiles?.discardDroppedImages === 'function') {
          unwrap(await window.workspaceFiles.discardDroppedImages(tokens));
        }
      }
      const imageGroups = new Map();
      for (const result of results) {
        if (!result.image) continue;
        const position = result.dropPosition || null;
        const key = result.dropId || 'dom-drop';
        if (!imageGroups.has(key)) imageGroups.set(key, {
          position, context: nativeDropTargets.get(result.dropId)?.context || null, entries: [],
        });
        imageGroups.get(key).entries.push(result);
      }
      // Insert all images before opening any mixed text-file drops, so opening
      // a text file cannot steal the original Markdown insertion target.
      for (const group of imageGroups.values()) {
        await importDroppedImages(group.entries, group.context);
      }
      for (const result of results) {
        if (result.image) continue;
        const side = result.side || nativeDropTargets.get(result.dropId)?.side || 'left';
        acceptExternal(result, side);
      }
      for (const result of results) nativeDropTargets.delete(result.dropId);
      lastDropTarget = null;
      if (results.length) incomingScheduled = true;
    } while (incomingScheduled && !document.querySelector('dialog[open]'));
  } catch (error) { showError(error); } finally { incomingBusy = false; }
}

async function activateLink(request, side = 'left') {
  const sequence = ++openRequest;
  pendingOpens++;
  try {
    const result = unwrap(await window.workspaceFiles.activateLink(request));
    if (sequence !== openRequest) return;
    if (result.type === 'file') { acceptFile(result.file, side); jumpToFragment(result.fragment, side); }
    else if (result.type === 'folder') applyFolder(result.folder);
    else if (result.type === 'anchor') jumpToFragment(result.fragment, side);
    else if (result.type === 'external') $('status').textContent = '已交由默认浏览器打开。';
  } catch (error) { showError(error); } finally { pendingOpens--; }
}

function isDirty(item) { return item.history.current.markdown !== item.savedText; }

function recoverySnapshot() {
  return documents.filter(isDirty).map(item => ({ key: item.key, name: item.name, kind: item.kind, file: item.file,
    savedText: item.savedText, content: item.history.current.markdown, mode: item.mode, lineEnding: item.lineEnding }));
}
async function flushRecovery() {
  if (!recoveryReady) return;
  capture(); secondary?.capture(); clearTimeout(recoveryTimer); recoveryTimer = null;
  const entries = recoverySnapshot(), serialized = JSON.stringify(entries);
  const write = recoveryWrites.catch(() => {}).then(async () => {
    if (serialized === lastRecovery) return;
    try { unwrap(await window.workspaceFiles.writeRecovery(entries)); lastRecovery = serialized; recoveryFailure = ''; }
    catch (error) { recoveryFailure = `恢复草稿写入失败：${error.message}`; showError(error); throw error; }
  });
  recoveryWrites = write;
  await write;
}
function scheduleRecovery() {
  if (!recoveryReady || recoveryTimer !== null) return;
  recoveryTimer = setTimeout(() => { recoveryTimer = null; flushRecovery().catch(() => {}); }, 400);
}
function newDocument() {
  capture(); secondary?.capture();
  const item = createDocument('未命名.md', '', 'markdown', `untitled:${crypto.randomUUID()}`);
  documents.push(item); selectDocument(documents.length - 1, { forceLeft: true });
}
async function openFile() {
  pendingOpens++;
  try { const result = unwrap(await window.workspaceFiles.openFile()); if (result) { droppedRequests.push(result); await drainOpenFiles(); } } catch (error) { showError(error); } finally { pendingOpens--; }
}
function askConflict(item) {
  if (resolveConflict || document.querySelector('dialog[open]')) return Promise.resolve('cancel');
  $('conflict-message').textContent = `${item.name} 已被其他程序修改。当前编辑内容仍保留，可重新载入磁盘版本或另存为。`;
  return new Promise(resolve => { resolveConflict = resolve; $('file-conflict').showModal(); });
}
function finishConflict(action) { const resolve = resolveConflict; resolveConflict = null; $('file-conflict').close(); resolve?.(action); }
function applyDisk(item, file) {
  item.file = file; item.savedText = file.content; item.history = new DocumentHistory(file.content);
  item.lineEnding = file.content.includes('\r\n') && !/(?<!\r)\n/.test(file.content) ? '\r\n' : '\n';
  item.externalChanged = false; item.missing = false;
  item.saveError = '';
  if (item === doc()) render({ focus: false }); else { secondary?.refresh({ force: true }); updateUI(); }
}
async function reloadDocument(item) {
  const file = unwrap(await window.workspaceFiles.inspect(item.file.key));
  if (file.missing) { item.missing = true; throw new Error('原文件已不存在，当前内容仍保留，请另存为。'); }
  applyDisk(item, file); await flushRecovery();
}
async function saveDocument(item = focusedDoc(), saveAs = false, format = null) {
  if (!item) return false;
  if (item.saving) { await item.saving; return format || isDirty(item) ? saveDocument(item, saveAs, format) : true; }
  capture(); secondary?.capture();
  const snapshot = item.history.current.markdown;
  item.saveError = '';
  const action = (async () => {
    try {
      const request = { name: item.name, content: snapshot, key: item.file?.key,
        revision: item.file?.revision, format, openKeys: documents.flatMap(entry => entry.file ? [entry.file.key] : []) };
      const result = unwrap(await (saveAs || !item.file ? window.workspaceFiles.saveAs(request) : window.workspaceFiles.save(request)));
      if (!result) return false;
      const oldKey = item.key, oldKind = item.kind;
      item.key = result.key; item.file = result; item.name = result.name; item.savedText = snapshot;
      recentHistory?.record('file', result.key);
      item.kind = result.kind; item.externalChanged = false; item.missing = false; item.history.closeGroup();
      if (secondary?.key === oldKey) {
        const state = secondary.states.get(oldKey); if (state) secondary.states.set(item.key, state);
        secondary.key = item.key;
      }
      if (item.kind === 'text') { item.mode = 'text'; if (item === doc()) mode = 'text'; }
      if (oldKind !== item.kind) {
        item.mode = item.kind === 'markdown' ? 'source' : 'text';
        if (item === doc()) mode = item.mode;
        if (secondary?.key === item.key) secondary.mode = item.mode;
        if (layout === 'sync') { layout = 'single'; $('layout-mode').value = layout; $('editors').dataset.layout = layout; secondary.bind(null); activePane = 'left'; }
        render({ focus: false });
      }
      if (rootFolder) await refreshFolder();
      updateUI(); await flushRecovery(); $('status').textContent = `已保存 · ${result.path}`;
      return true;
    } catch (error) {
      if (error.code === 'FILE_MISSING') { item.missing = true; return 'missing'; }
      if (error.code === 'FILE_CONFLICT') { item.externalChanged = true; return 'conflict'; }
      item.saveError = error.message; showError(error); return false;
    }
  })();
  item.saving = action; updateUI();
  let result;
  try { result = await action; } finally { item.saving = null; updateUI(); }
  if (result === 'missing') return saveDocument(item, true, format);
  if (result === 'conflict') {
    const choice = await askConflict(item);
    if (choice === 'save-as') return saveDocument(item, true, format);
    if (choice === 'reload') { try { await reloadDocument(item); } catch (error) { showError(error); } }
    return false;
  }
  return result;
}

// Images are always persisted by the Rust API before their Markdown reference
// is inserted; never bypass the existing document history or save baseline.
function commitManagedImages(item, insertedImages, {
  side = activePane, expectedLayout = layout, expectedText = null, sourceCaret = null,
} = {}) {
  if (!insertedImages?.length) return false;
  if (!item || focusedDoc() !== item || activePane !== side || layout !== expectedLayout
    || composing || secondary?.composing || item.saving) {
    throw new Error('插入期间文档、编辑区域或布局已变化；图片已保存但未插入，请返回原文档手动引用。');
  }
  if (expectedText !== null && item.history.current.markdown !== expectedText) {
    throw new Error('插入期间文档内容已变化；图片已保存但未插入，未覆盖已有修改。');
  }
  // DOM offsets in rendered WYSIWYG are not Markdown offsets. Follow the
  // source-only insertion policy of Issue #5, including sync split mode.
  if (layout === 'sync' && activePane === 'left') focusPane('right');
  else if (activePane === 'right' && secondary?.mode === 'visual') secondary.setMode('source');
  else if (activePane === 'left' && mode === 'visual') setMode('source');
  capture(); secondary?.capture();
  const right = activePane === 'right';
  const host = right ? secondary?.source : source;
  if (!host || focusedDoc() !== item || !item.file) {
    throw new Error('插入期间目标文档已失效，图片已保存但未插入。');
  }
  const current = host.value;
  const existing = item.history.current.markdown.replace(/\r\n?/g, '\n');
  if (current !== existing || (expectedText !== null && existing !== expectedText.replace(/\r\n?/g, '\n'))) {
    throw new Error('插入期间编辑区内容已变化，请手动补充图片引用。');
  }

  // Preserve the batch order and record every reference as one Undo/Redo edit.
  const batch = insertImageReferences(
    current, sourceCaret === null ? host.selectionStart : sourceCaret,
    insertedImages.map(image => image.relativePath), item.lineEnding || '\n');
  const { text, caret: finalCaret } = batch;
  item.history.closeGroup();
  if (!item.history.record(text, finalCaret, null)) return false;
  item.history.closeGroup();
  if (right) {
    secondary.state.caret = finalCaret;
    secondary.refresh({ force: true });
    if (item === doc()) render({ focus: false });
    else updateUI();
  } else render({ focus: false });
  scheduleRecovery();
  $('status').textContent = '已插入 ' + insertedImages.length + ' 张图片（按 Ctrl+S 保存文档）';
  return true;
}

function commitManagedImage(item, inserted, options = {}) {
  return commitManagedImages(item, [inserted], options);
}

// Issue #5: native picker imports images from the user's selected file.
let imagePickerBusy = false;
async function insertLocalImage() {
  const item = focusedDoc();
  if (!item || item.kind !== 'markdown' || item.saving || composing || secondary?.composing || imagePickerBusy) return;
  if (typeof window.workspaceFiles?.chooseImageAndImport !== 'function') {
    showError(new Error('当前文件宿主不支持图片资产导入，请使用 Tauri 版本。'));
    return;
  }
  if (!item.file && !await saveDocument(item, true)) return;
  if (!item.file || focusedDoc() !== item) return;
  const side = activePane, openedLayout = layout;
  imagePickerBusy = true;
  try {
    const inserted = unwrap(await window.workspaceFiles.chooseImageAndImport(item.file.key));
    if (!inserted) return;
    commitManagedImage(item, inserted, { side, expectedLayout: openedLayout });
  } catch (error) { showError(error); } finally { imagePickerBusy = false; }
}

// Issue #6: screenshot clipboardData is captured from an actual paste event.
// Only Markdown editor targets are intercepted; normal text clipboard paste
// and paste into search/menus/dialogs retain the native behavior.
const imagePasteBusy = new WeakSet();
function imagePasteContext(event) {
  // Legacy Electron host has no scoped binary import API; preserve its paste behavior.
  if (typeof window.workspaceFiles?.importImageBytes !== 'function') return null;
  if (document.querySelector('dialog[open]') || composing || secondary?.composing) return null;
  const target = event.target;
  if (!target?.closest?.('.cm-content, .vditor-reset')) return null;
  const pane = target.closest('#left-pane, #right-pane');
  if (!pane || pane.hidden) return null;
  const side = pane.id === 'right-pane' ? 'right' : 'left';
  if (side === 'right' && (layout === 'single' || !secondary?.initialized)) return null;
  if (activePane !== side) focusPane(side);
  if (side === 'right') secondary?.capture(); else capture();
  const item = side === 'right' ? secondary?.document : doc();
  if (!item || item.kind !== 'markdown') return null;
  const currentMode = side === 'right' ? secondary.mode : mode;
  const host = side === 'right' ? secondary.source : source;
  const rawCaret = currentMode === 'visual'
    ? richCaretToMarkdown(side === 'right' ? secondary.root : richRoot(), item)
    : host.selectionStart;
  const sourceCaret = currentMode === 'visual'
    ? item.history.current.markdown.slice(0, rawCaret).replace(/\r\n/g, '\n').length
    : rawCaret;
  return {
    item, side, layout, text: item.history.current.markdown,
    sourceCaret, fileKey: item.file?.key || null,
  };
}

async function pasteClipboardImage(image, context) {
  const { item, side, fileKey } = context;
  if (imagePasteBusy.has(item)) throw new Error('正在插入上一张截图，请完成后再粘贴。');
  imagePasteBusy.add(item);
  try {
    const bytes = await imageClipboardBytes(image);
    if (focusedDoc() !== item || activePane !== side || layout !== context.layout) {
      throw new Error('剪贴板读取期间已切换文档，请返回原文档重新粘贴。');
    }
    if (item.history.current.markdown !== context.text) {
      throw new Error('剪贴板读取期间文档已更新，请重新粘贴以免覆盖最新内容。');
    }
    if (item.saving) throw new Error('文档正在保存，请完成后重新粘贴截图。');
    if (typeof window.workspaceFiles?.importImageBytes !== 'function') {
      throw new Error('当前文件宿主无法保存截图，请使用 Tauri 版本的“插入图片…”。');
    }
    // Require a stable document directory for relative paths.
    if (!item.file && !await saveDocument(item, true)) return;
    if (!item.file || !item.file.key || (fileKey && item.file.key !== fileKey)
      || focusedDoc() !== item || activePane !== side || layout !== context.layout
      || item.history.current.markdown !== context.text) {
      throw new Error('保存或导入期间文档状态已变化，截图未写入 Markdown。');
    }
    const importedKey = item.file.key;
    const result = unwrap(await window.workspaceFiles.importImageBytes({
      documentKey: importedKey, bytes,
    }));
    if (item.file?.key !== importedKey) {
      throw new Error('导入后文件身份发生变化，图片已保存但未插入。');
    }
    commitManagedImage(item, result, {
      side, expectedLayout: context.layout, expectedText: context.text,
      sourceCaret: context.sourceCaret,
    });
  } finally {
    imagePasteBusy.delete(item);
  }
}

bindImagePaste({
  getContext: imagePasteContext,
  pasteImage: pasteClipboardImage,
  onError: showError,
});

function dropPoint(position, physical = true) {
  if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y)) return null;
  const scale = physical ? (window.devicePixelRatio || 1) : 1;
  return { x: position.x / scale, y: position.y / scale };
}

function pointForDrop(position) {
  const nativePoint = dropPoint(position, true);
  const domPoint = lastDropTarget ? dropPoint(lastDropTarget, false) : null;
  if (!nativePoint) return domPoint;
  if (domPoint && Math.hypot(nativePoint.x - domPoint.x, nativePoint.y - domPoint.y) <= 8) return domPoint;
  return nativePoint;
}

function sideAtDrop(position, fallback = 'left') {
  const point = pointForDrop(position);
  if (!point) return fallback;
  const element = document.elementFromPoint(point.x, point.y);
  const pane = element?.closest?.('#left-pane, #right-pane');
  if (pane?.id === 'right-pane' && !pane.hidden) return 'right';
  if (pane?.id === 'left-pane' && !pane.hidden) return 'left';
  return fallback;
}

function placeRichCaret(root, point) {
  let range = document.caretRangeFromPoint?.(point.x, point.y) || null;
  if (!range) {
    const position = document.caretPositionFromPoint?.(point.x, point.y);
    if (position) {
      range = document.createRange();
      range.setStart(position.offsetNode, position.offset);
      range.collapse(true);
    }
  }
  if (!range || !root.contains(range.startContainer)) return false;
  range.collapse(true);
  const selection = getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}

function imageDropContext(position) {
  if (document.querySelector('dialog[open]') || composing || secondary?.composing) return null;
  const point = pointForDrop(position);
  const element = point ? document.elementFromPoint(point.x, point.y) : null;
  const editor = element?.closest?.('.cm-content, .vditor-reset');
  const pane = editor?.closest?.('#left-pane, #right-pane');
  if (!point || !editor || !pane || pane.hidden) return null;
  const side = pane.id === 'right-pane' ? 'right' : 'left';
  if (side === 'right' && (layout === 'single' || !secondary?.initialized)) return null;
  focusPane(side);
  const item = side === 'right' ? secondary?.document : doc();
  if (!item || item.kind !== 'markdown' || item.saving) return null;
  const currentMode = side === 'right' ? secondary.mode : mode;
  const host = side === 'right' ? secondary.source : source;
  let sourceCaret;
  if (currentMode === 'visual') {
    const root = side === 'right' ? secondary.root : richRoot();
    if (!placeRichCaret(root, point)) return null;
    if (side === 'right') {
      secondary.capture();
      const markdownCaret = richCaretToMarkdown(root, item);
      secondary.state.caret = markdownCaret;
      item.history.current.caret = markdownCaret;
    } else capture();
    const markdownCaret = visualDropCaretToSource(item.history.current.markdown,
      root, getSelection());
    if (markdownCaret === null) return null;
    sourceCaret = item.history.current.markdown.slice(0, markdownCaret).replace(/\r\n/g, '\n').length;
  } else {
    const view = host?.codeEditor?.view;
    const position = view?.posAtCoords(point);
    if (position === null || position === undefined) return null;
    view.dispatch({ selection: { anchor: position } });
    view.focus();
    if (side === 'right') secondary.capture(); else capture();
    sourceCaret = host.selectionStart;
  }
  return {
    item, side, layout, text: item.history.current.markdown,
    sourceCaret, fileKey: item.file?.key || null,
  };
}

const imageDropBusy = new WeakSet();
async function importDroppedImages(entries, context) {
  const tokens = entries.map(entry => entry.image.token).filter(Boolean);
  const discard = async () => {
    if (tokens.length && typeof window.workspaceFiles?.discardDroppedImages === 'function') {
      try { unwrap(await window.workspaceFiles.discardDroppedImages(tokens)); } catch {}
    }
  };
  if (!context) {
    await discard();
    showError(new Error('无法确认图片插入位置，请切到 Markdown 源码模式后重新拖入。'));
    return;
  }
  const { item, side } = context;
  if (imageDropBusy.has(item)) {
    await discard();
    showError(new Error('该文档正在处理上一批图片，请稍后再拖入。'));
    return;
  }
  imageDropBusy.add(item);
  try {
    if (document.querySelector('dialog[open]') || composing || secondary?.composing || item.saving) {
      throw new Error('目标文档正在处理其他操作，请完成后重新拖入图片。');
    }
    capture(); secondary?.capture();
    if (focusedDoc() !== item || activePane !== side || layout !== context.layout
      || item.history.current.markdown !== context.text || item.file?.key !== (context.fileKey || undefined)) {
      throw new Error('排队期间目标文档或内容发生变化，请重新拖入图片。');
    }
    if (!item.file && !await saveDocument(item, true)) return;
    if (!item.file || item.kind !== 'markdown' || !item.file.key
      || (context.fileKey && item.file.key !== context.fileKey)
      || focusedDoc() !== item || activePane !== side || layout !== context.layout
      || item.history.current.markdown !== context.text) {
      throw new Error('保存期间目标文档或内容发生变化，图片尚未导入。');
    }
    if (typeof window.workspaceFiles?.importDroppedImages !== 'function') {
      throw new Error('当前宿主不支持安全的原生图片拖入，请使用 Tauri 版本。');
    }
    const importDocumentKey = item.file.key;
    const results = unwrap(await window.workspaceFiles.importDroppedImages({
      documentKey: importDocumentKey, tokens,
    }));
    const byToken = new Map(results.map(result => [result.token, result]));
    const inserted = [], failures = [];
    for (const entry of entries) {
      const image = entry.image;
      const result = byToken.get(image.token);
      if (!result) failures.push(image.name + '：未收到导入结果');
      else if (result.error) failures.push(image.name + '：' + result.error);
      else inserted.push({ relativePath: result.relativePath });
    }
    if (document.querySelector('dialog[open]') || composing || secondary?.composing || item.saving
      || focusedDoc() !== item || activePane !== side || layout !== context.layout
      || item.kind !== 'markdown' || item.file?.key !== importDocumentKey
      || item.history.current.markdown !== context.text) {
      if (inserted.length) {
        throw new Error('拖入期间已切换文档或修改正文；' + inserted.length
          + ' 张图片已安全保存到原文档资源目录，但未插入引用，请返回原文档手动引用。');
      }
      throw new Error('拖入期间文档状态已变化，未修改 Markdown。');
    }
    if (inserted.length) {
      commitManagedImages(item, inserted, {
        side, expectedLayout: context.layout, expectedText: context.text,
        sourceCaret: context.sourceCaret,
      });
    }
    if (failures.length) {
      $('status').textContent = (inserted.length ? '已插入 ' + inserted.length + ' 张图片；' : '')
        + failures.length + ' 张图片导入失败：' + failures.join('；');
    }
  } catch (error) {
    showError(error);
  } finally {
    await discard();
    imageDropBusy.delete(item);
  }
}

async function scanExternalFiles(prompt = false) {
  if (!incomingReady || scanning || composing || document.querySelector('dialog[open]')) return;
  scanning = true; capture(); secondary?.capture();
  try {
    for (const item of documents.filter(entry => entry.file && !entry.saving)) {
      const file = unwrap(await window.workspaceFiles.inspect(item.file.key));
      if (!documents.includes(item)) continue;
      if (file.missing) { item.missing = true; continue; }
      if (file.revision === item.file.revision) continue;
      if (!isDirty(item)) applyDisk(item, file);
      else {
        item.externalChanged = true;
        if (prompt && item.notifiedRevision !== file.revision) {
          item.notifiedRevision = file.revision;
          const choice = await askConflict(item);
          if (choice === 'save-as') await saveDocument(item, true);
          else if (choice === 'reload') await reloadDocument(item);
        }
      }
    }
    updateUI();
  } catch (error) { showError(error); } finally { scanning = false; }
}

function restoreDrafts(entries) {
  for (const entry of entries) {
    if (documents.some(item => item.key === entry.key)) continue;
    const item = createDocument(entry.name, entry.savedText, entry.kind, entry.key, entry.file);
    item.history.record(entry.content); item.mode = entry.mode; item.lineEnding = entry.lineEnding;
    documents.push(item);
  }
  recoveryReady = true;
  if (documents.length) selectDocument(documents.length - 1, { forceLeft: true });
  scheduleRecovery();
}

function finishCloseDialog(action) {
  const resolve = resolveCloseDialog;
  resolveCloseDialog = null;
  $('close-confirm').close(action);
  resolve?.(action);
}

async function closeDocuments(keys, {beforeRemove = null} = {}) {
  if (closingTabs) { await closingCompletion; return closeDocuments(keys, {beforeRemove}); }
  capture(); secondary?.capture();
  const requested = new Set(keys);
  const targets = documents.filter(item => requested.has(item.key));
  if (!targets.length && !beforeRemove) return true;
  closingTabs = true;
  let finishClosing;
  closingCompletion = new Promise(resolve => { finishClosing = resolve; });
  try {
    const dirty = targets.filter(isDirty);
    if (dirty.length) {
      $('close-message').textContent = `${dirty.map(item => item.name).join('、')} 有未保存的修改，是否保存后关闭？`;
      const choice = await new Promise(resolve => {
        const dialog = $('close-confirm');
        resolveCloseDialog = resolve;
        dialog.returnValue = ''; dialog.showModal();
      });
      if (choice === 'cancel') return false;
      if (choice === 'save') for (const item of dirty) if (!await saveDocument(item) || isDirty(item)) return false;
    }
    // Persist the final named-tab identities after Save As / save decisions,
    // but before closing removes the tabs. A canceled close never reaches here.
    if (beforeRemove) await beforeRemove();
    openRequest++;
    const activeKey = doc()?.key;
    const previousIndex = activeIndex;
    for (let i = documents.length - 1; i >= 0; i--) if (targets.includes(documents[i])) documents.splice(i, 1);
    const surviving = documents.findIndex(item => item.key === activeKey);
    activeIndex = surviving >= 0 ? surviving : Math.min(previousIndex, documents.length - 1);
    if (secondary?.key && !secondary.document) { secondary.bind(null); activePane = 'left'; }
    if (layout === 'sync' && doc()?.kind !== 'markdown') {
      layout = 'single'; activePane = 'left'; secondary?.bind(null);
      $('layout-mode').value = layout; $('editors').dataset.layout = layout;
    }
    mode = doc()?.mode || 'visual'; render(); await flushRecovery(); return true;
  } finally { closingTabs = false; finishClosing(); }
}

function showTabMenu(event, key) {
  event.preventDefault(); $('file-menu').hidden = true;
  const index = documents.findIndex(item => item.key === key);
  if (index < 0) return;
  if (focusedDoc()?.key !== key) selectDocument(index);
  const item = documents[index];
  const menu = $('tab-menu');
  const commands = [
    ['关闭', () => closeDocuments([key])],
    ['关闭其他标签页', () => closeDocuments(documents.filter(entry => entry.key !== key).map(entry => entry.key))],
    ['关闭右侧标签页', () => closeDocuments(documents.slice(documents.indexOf(item) + 1).map(entry => entry.key))],
    ['关闭全部标签页', () => closeDocuments(documents.map(entry => entry.key))],
    ['移到右侧显示', () => moveFileRight(key)],
    ['在左侧打开', () => selectDocument(documents.indexOf(item), { forceLeft: true })],
    ['预览 + 源码同步', () => { selectDocument(documents.indexOf(item), { forceLeft: true }); setLayout('sync'); }, item.kind !== 'markdown'],
    ['重命名…', () => fileRename.open({ id: item.file.id, root: item.file.root }),
      !item.file || typeof window.workspaceFiles.prepareFileRename !== 'function'],
    ['移动到目录…', () => fileRename.open({ id: item.file.id, root: item.file.root }, true),
      !item.file || typeof window.workspaceFiles.prepareFileRename !== 'function'],
    ['复制完整路径', () => window.workspaceFiles.fileAction({ action: 'copy-path', key }).then(unwrap), !item.file],
    ['在文件夹中显示', () => window.workspaceFiles.fileAction({ action: 'reveal', key }).then(unwrap), !item.file],
  ];
  menu.replaceChildren(...commands.map(([label, action, disabled]) => {
    const button = document.createElement('button'); button.textContent = label;
    button.setAttribute('role', 'menuitem'); button.disabled = Boolean(disabled);
    button.onclick = () => { menu.hidden = true; Promise.resolve(action()).catch(showError); };
    return button;
  }));
  menu.hidden = false;
  menu.style.left = `${Math.max(8, Math.min(event.clientX, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(event.clientY, innerHeight - menu.offsetHeight - 8))}px`;
  menu.querySelector('button:not(:disabled)').focus();
}

function renderTree(entries, container, scope = rootFolder?.path) {
  container.replaceChildren(...entries.map(entry => {
    if (entry.type === 'directory') {
      const details = document.createElement('details');
      details.dataset.directoryId = entry.id;
      const summary = document.createElement('summary');
      summary.append(icon('folder'), document.createTextNode(entry.name));
      const children = document.createElement('div');
      children.className = 'tree-children';
      let loaded = false;
      let pending = null;
      details.loadChildren = () => {
        if (loaded) return Promise.resolve();
        if (!pending) pending = window.workspaceFiles.list(entry.id, scope).then(unwrap).then(nested => {
          renderTree(nested, children, scope); loaded = true;
        }).finally(() => { pending = null; });
        return pending;
      };
      details.addEventListener('toggle', async () => {
        if (!details.open) return;
        try { await details.loadChildren(); } catch (error) { showError(error); }
      });
      details.append(summary, children);
      summary.oncontextmenu = event => showFileMenu(event, { ...entry, root: scope });
      return details;
    }
    const button = document.createElement('button');
    button.append(icon('file'), document.createTextNode(entry.name));
    button.title = entry.id;
    button.dataset.fileId = entry.id;
    button.onclick = () => openWorkspaceFile(entry.id, 'left', scope).catch(showError);
    button.oncontextmenu = event => showFileMenu(event, { ...entry, root: scope });
    return button;
  }));
  if (!entries.length) {
    const note = document.createElement('p'); note.className = 'empty-note';
    note.textContent = '没有可读取的文本文件。'; container.append(note);
  }
}

async function chooseFolder() {
  $('choose-folder').disabled = true;
  try {
    const folder = unwrap(await window.workspaceFiles.chooseFolder());
    if (!folder) return;
    applyFolder(folder);
  } catch (error) { showError(error); }
  finally { $('choose-folder').disabled = false; }
}

function applyFolder(folder, { reveal = true } = {}) {
  recentHistory?.record('folder', folder.path);
  rootFolder = folder;
  $('refresh-folder').disabled = false;
  $('new-markdown').disabled = false;
  $('parent-folder').disabled = /^[A-Za-z]:[\\/]?$/.test(folder.path) || folder.path === '/';
  $('folder-name').textContent = folder.path; $('folder-name').title = folder.path;
  $('examples-section').open = false; renderTree(folder.entries, $('file-tree'));
  if (reveal) {
    workbench?.sidebar('files');
    $('files').hidden = false; $('outline').hidden = true;
    $('files-tab').setAttribute('aria-selected', 'true'); $('outline-tab').setAttribute('aria-selected', 'false');
  }
  updateUI();
}

async function openWorkspaceFile(id, side = 'left', scope = rootFolder?.path) {
  const request = ++openRequest;
  pendingOpens++;
  try {
    const file = unwrap(await window.workspaceFiles.read(id, scope));
    if (request !== openRequest) return -1;
    return acceptFile(file, side);
  } finally { pendingOpens--; }
}

async function refreshFolder() {
  if (!rootFolder) return;
  $('refresh-folder').disabled = true;
  try {
    const scope = rootFolder.path;
    const entries = unwrap(await window.workspaceFiles.list('', scope));
    if (rootFolder.path === scope) renderTree(entries, $('file-tree'), scope);
    updateUI();
  } catch (error) { showError(error); }
  finally { $('refresh-folder').disabled = false; }
}

function restoreTextCaret(root, offset) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    if (offset <= node.length) {
      const range = document.createRange();
      range.setStart(node, offset);
      range.collapse(true);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    offset -= node.length;
  }
  const range = document.createRange();
  range.selectNodeContents(root);
  range.collapse(false);
  getSelection().removeAllRanges();
  getSelection().addRange(range);
}

// Source Markdown is authoritative; a selection move or mode switch never
// serializes a read-only rendered view. Repeated text is disambiguated by
// occurrence order rather than a first-match String#indexOf.
function richCaretToMarkdown(root = richRoot(), item = doc(), markdown = item?.history.current.markdown) {
  if (!item) return 0;
  const visiblePrefix = renderedSelectionPrefix(root, getSelection());
  if (visiblePrefix === null) return item.history.current.caret;
  return visualCaretToSource(markdown, visiblePrefix, item.history.current.caret);
}

function markdownCaretToRich(offset) {
  const root = richRoot();
  const markdown = doc().history.current.markdown;
  const position = sourceCaretToVisual(markdown, root.textContent, offset);
  restoreTextCaret(root, position);
}
function capture() {
  if (loading || !engine || !doc()) return;
  const before = doc().history.current.markdown;
  if (mode !== 'visual') {
    const caret = source.value.slice(0, source.selectionStart).replace(/\n/g, doc().lineEnding).length;
    if (sourceDirty) {
      doc().history.record(source.value.replace(/\n/g, doc().lineEnding), caret, mode);
      sourceDirty = false;
    } else doc().history.current.caret = caret;
    doc().scrollTop = source.scrollTop;
  } else {
    doc().visualScrollTop = richRoot().scrollTop;
    if (richDirty) {
      try {
        const markdown = preserveUnchangedTables(doc().history.current.markdown, preserveProtectedBlocks(doc().history.current.markdown, engine.getValue())).replace(/\r?\n/g, doc().lineEnding);
        doc().history.record(markdown, richCaretToMarkdown(richRoot(), doc(), markdown), 'visual');
      } catch (error) {
        richDirty = false;
        render();
        $('status').textContent = error.message;
        return;
      }
      richDirty = false;
    } else if (richRoot().contains(getSelection().anchorNode)) {
      doc().history.current.caret = richCaretToMarkdown();
    }
  }
  if (doc().history.current.markdown !== before) secondary?.refresh();
}

function updateUI() {
  if(incomingReady) folderFollower.follow();
  workbench?.update(); encodingMenu?.update(); comparison?.update(); findPanel?.refresh();
  source.codeEditor.setContext(doc()).catch(showError);
  const active = focusedDoc();
  const viewMode = activePane === 'right' ? secondary?.mode : mode;
  const plainText = active?.kind === 'text';
  $('mode-controls').hidden = plainText || !active || layout === 'sync';
  $('text-mode-label').hidden = !plainText;
  $('mode-shortcut').hidden = plainText || !active || layout === 'sync';
  $('editor-title').textContent = active?.name || '开始写作';
  $('editor-hint').textContent = active?.file?.path || '新建文档，或打开本地文件和文件夹。';
  $('editor-hint').title = $('editor-hint').textContent;
  $('editor-title').title = active?.file?.path || active?.name || '';
  $('visual-mode').setAttribute('aria-pressed', String(viewMode === 'visual'));
  $('source-mode').setAttribute('aria-pressed', String(viewMode === 'source'));
  $('undo').disabled = !active?.history.canUndo;
  $('redo').disabled = !active?.history.canRedo;
  const modeLabel = plainText ? '纯文本' : viewMode === 'visual' ? '可视编辑' : '源码模式';
  $('insert-image').disabled = !active || active.kind !== 'markdown' || Boolean(active.saving)
    || typeof window.workspaceFiles?.chooseImageAndImport !== 'function';
  $('save-file').disabled = !active || Boolean(active.saving);
  $('save-as').disabled = !active || Boolean(active.saving);
  const stateLabel = active?.saving ? '正在保存…' : active?.saveError ? `保存失败：${active.saveError}` : active?.missing ? '原文件已不存在，请另存为' : active?.externalChanged ? '磁盘文件已变化，保存前需要处理' : active && isDirty(active) ? '未保存' : active && !active.file ? '未命名' : '已保存';
  $('status').textContent = recoveryFailure || (active ? `${modeLabel}${active.file ? ` · ${active.file.encoding}` : ''} · ${stateLabel}` : '没有打开的文档');
  document.title = active ? `${isDirty(active) ? '● ' : ''}${active.name} — SuperMarkdown` : 'SuperMarkdown';
  source.setAttribute('aria-label', doc()?.kind === 'text' ? '纯文本内容' : 'Markdown 源码');
  source.classList.toggle('markdown-source', doc()?.kind === 'markdown');
  $('left-pane-name').textContent = doc() ? `左侧 · ${doc().name}` : '左侧';
  $('left-pane').classList.toggle('active-pane', activePane === 'left');
  $('right-pane').classList.toggle('active-pane', activePane === 'right');
  $('layout-hint').textContent = layout === 'sync' ? '同一文档，左右均可编辑，内容同步' : layout === 'files' ? '点击左侧或右侧正文选择当前编辑区域' : '';
  $('layout-mode').title = $('layout-hint').textContent || '选择正文显示布局';
  if (active && active.statsText !== active.history.current.markdown) { active.statsText = active.history.current.markdown; active.stats = documentStats(active.statsText); }
  $('word-count').textContent = active ? `总行数 ${active.stats.lines.toLocaleString()} · 总字符数 ${active.stats.characters.toLocaleString()}` : '';
  for (const id of ['examples', 'tabs']) {
    $(id).replaceChildren(...documents.flatMap((item, i) => {
      if (id === 'examples' && item.file) return [];
      const button = document.createElement('button');
      const dirty = isDirty(item);
      button.textContent = (id === 'examples' ? '▤  ' : '') + item.name + (dirty ? ' ·' : '');
      button.title = item.file?.path || item.name;
      button.className = item.key === active?.key ? 'active' : '';
      button.onclick = () => selectDocument(i);
      if (id === 'examples') return [button];
      const tab = document.createElement('div'); tab.className = 'document-tab' + (item.key === active?.key ? ' active' : '');
      tab.dataset.documentKey = item.key;
      button.className = 'tab-select'; button.setAttribute('role', 'tab'); button.setAttribute('aria-selected', String(item.key === active?.key));
      if (layout === 'files' && item.key === secondary?.key) button.textContent += ' [右侧]';
      const close = document.createElement('button'); close.className = 'tab-close'; close.textContent = '×';
      close.setAttribute('aria-label', `关闭 ${item.name}`); close.title = `关闭 ${item.name}`;
      close.onclick = () => closeDocuments([item.key]);
      tab.oncontextmenu = event => showTabMenu(event, item.key);
      tab.onauxclick = event => { if (event.button === 1) { event.preventDefault(); closeDocuments([item.key]); } };
      tab.append(button, close);
      return [tab];
    }));
  }
  $('file-tree').querySelectorAll('button[data-file-id]').forEach(button => {
    const activeId = active?.file?.directory === rootFolder?.path ? active.file.name : active?.file?.root === rootFolder?.path ? active.file.id : null;
    button.classList.toggle('active', Boolean(activeId) && button.dataset.fileId === activeId);
  });
  const headings = plainText || !active ? [] : [...active.history.current.markdown.matchAll(/^(#{1,6})\s+(.+)$/gm)];
  $('outline').replaceChildren(...headings.map((match, headingIndex) => {
    const button = document.createElement('button');
    button.textContent = match[2];
    button.style.paddingLeft = `${12 + (match[1].length - 1) * 12}px`;
    button.onclick = () => {
      if (activePane === 'right') {
        const heading = [...secondary.root.querySelectorAll('h1,h2,h3,h4,h5,h6')][headingIndex];
        secondary.jump(heading, match.index);
      } else if (mode === 'source') {
        source.focus();
        source.setSelectionRange(match.index, match.index);
        const lineHeight = parseFloat(getComputedStyle(source).lineHeight);
        source.scrollTop = doc().history.current.markdown.slice(0, match.index).split('\n').length * lineHeight - 60;
      } else {
        jumpToHeading([...richRoot().querySelectorAll('h1,h2,h3,h4,h5,h6')][headingIndex]);
      }
    };
    return button;
  }));
  if (plainText) {
    const note = document.createElement('p'); note.className = 'empty-note';
    note.textContent = '纯文本文件不提供 Markdown 标题大纲。';
    $('outline').append(note);
  }
  scheduleRecovery();
  hydrateVisibleImages();
}

function render({ focus = true } = {}) {
  $('right-pane').hidden = layout === 'single';
  $('left-pane').querySelector('.pane-heading').hidden = layout === 'single';
  clearLinkPreview(); hideFloatingMenu();
  $('empty-state').hidden = Boolean(doc());
  if (!doc()) {
    $('rich').hidden = true; source.hidden = true; source.value = '';
    syncSecondary(); updateUI(); return;
  }
  loading = true;
  const state = doc().history.current;
  source.value = state.markdown;
  if (mode === 'visual') {
    richRoot().parentElement.classList.add('outline-navigation');
    engine.setValue(state.markdown, true);
    richRoot().querySelectorAll('code.language-mermaid, [data-type="math-block"]').forEach(node => {
      const block = node.closest('.vditor-wysiwyg__block') || node;
      block.setAttribute('contenteditable', 'false');
      block.setAttribute('title', '切换源码模式修改此内容');
    });
  }
  $('rich').hidden = mode !== 'visual';
  source.hidden = mode === 'visual';
  if (mode !== 'visual') {
    if (focus) source.focus();
    const caret = state.markdown.slice(0, state.caret).replace(/\r\n/g, '\n').length;
    source.setSelectionRange(caret, caret);
    source.scrollTop = doc().scrollTop ?? 0;
  } else {
    if (focus) { engine.focus(); markdownCaretToRich(state.caret); }
    richRoot().scrollTop = doc().visualScrollTop ?? 0;
  }
  richDirty = false;
  sourceDirty = false;
  loading = false;
  syncSecondary();
  updateUI();
  findPanel?.refresh(true);
}

function setMode(next) {
  if (layout === 'sync') return;
  if (activePane === 'right') { secondary?.setMode(next); return; }
  if (next === mode || composing || !doc() || doc().kind !== 'markdown') return;
  capture();
  doc().history.closeGroup();
  mode = next;
  doc().mode = next;
  render();
}

function selectDocument(index, { forceLeft = false } = {}) {
  if (!documents[index]) return;
  if (!forceLeft && layout === 'files' && secondary?.key === documents[index].key) { secondary.focus(); updateUI(); return; }
  capture(); secondary?.capture();
  if (doc()) { doc().history.closeGroup(); doc().mode = mode; }
  activeIndex = index;
  activePane = 'left';
  mode = doc().mode;
  if (layout === 'sync') {
    if (doc().kind !== 'markdown') { layout = 'single'; $('layout-mode').value = 'single'; $('editors').dataset.layout = 'single'; $('right-pane').hidden = true; secondary?.bind(null); }
    else { mode = 'visual'; doc().mode = 'visual'; }
  }
  render();
  if(incomingReady) folderFollower.follow(true);
}

function undo() { if (activePane === 'right') secondary?.undoRedo('undo'); else if (doc()) { capture(); doc().history.undo(); render(); } }
function redo() { if (activePane === 'right') secondary?.undoRedo('redo'); else if (doc()) { capture(); doc().history.redo(); render(); } }

document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'w') {
    event.preventDefault(); event.stopImmediatePropagation();
    if (!document.querySelector('dialog[open]') && !event.isComposing && focusedDoc()) closeDocuments([focusedDoc().key]);
    return;
  }
  if (document.querySelector('dialog[open]')) return;
  if (event.key === 'Escape') { $('tab-menu').hidden = true; $('file-menu').hidden = true; clearLinkPreview(); }
  if (!(event.ctrlKey || event.metaKey) || event.isComposing) return;
  const key = event.key.toLowerCase();
  // 查找输入框里的 Ctrl+Z/Y 属于查询文字编辑，不应触发文档撤销/重做。
  if ((key === 'z' || key === 'y') && event.target?.closest?.('#find-panel')) return;
  if (['s', 'o', 'n'].includes(key)) {
    event.preventDefault(); event.stopImmediatePropagation();
    if (key === 's') saveDocument(focusedDoc(), event.shiftKey);
    else if (key === 'o') openFile(); else newDocument();
    return;
  }
  if (key === 'z' || key === 'y') {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (key === 'y' || event.shiftKey) redo(); else undo();
  }
  if (key === 'm' && event.shiftKey) {
    event.preventDefault(); event.stopImmediatePropagation();
    setMode((activePane === 'right' ? secondary?.mode : mode) === 'visual' ? 'source' : 'visual');
  }
}, true);

document.addEventListener('editor-batch-boundary', () => focusedDoc()?.history.closeGroup());
document.addEventListener('compositionstart', () => { composing = true; });
document.addEventListener('compositionend', () => { composing = false; setTimeout(() => { capture(); updateUI(); }, 0); });
source.addEventListener('input', event => { if (event.target !== source) return; sourceDirty = true; if (!event.isComposing) { capture(); updateUI(); } });
$('rich').addEventListener('input', () => { if (!loading) richDirty = true; }, true);
for (const id of ['visual-mode', 'source-mode', 'undo', 'redo']) {
  $(id).addEventListener('pointerdown', event => { if (activePane === 'right') secondary?.capture(); else capture(); event.preventDefault(); });
}
$('visual-mode').onclick = () => setMode('visual');
$('source-mode').onclick = () => setMode('source');
$('undo').onclick = undo;
$('redo').onclick = redo;
$('close-cancel').onclick = () => finishCloseDialog('cancel');
$('close-discard').onclick = () => finishCloseDialog('discard');
$('close-save').onclick = () => finishCloseDialog('save');
$('close-confirm').addEventListener('cancel', event => { event.preventDefault(); finishCloseDialog('cancel'); });
for (const id of ['save-file', 'save-as', 'open-file', 'new-document']) $(id).addEventListener('pointerdown', event => { capture(); secondary?.capture(); event.preventDefault(); });
$('insert-image').onclick = () => insertLocalImage();
$('save-file').onclick = () => saveDocument();
$('save-as').onclick = () => saveDocument(focusedDoc(), true);
$('open-file').onclick = openFile;
$('new-document').onclick = newDocument;
$('conflict-cancel').onclick = () => finishConflict('cancel');
$('conflict-reload').onclick = () => finishConflict('reload');
$('conflict-save-as').onclick = () => finishConflict('save-as');
$('file-conflict').addEventListener('cancel', event => { event.preventDefault(); finishConflict('cancel'); });
$('recovery-restore').onclick = () => {
  $('recovery-dialog').close(); restoreDrafts(startup.drafts); finishStartup().catch(showError);
};
$('recovery-discard').onclick = async () => {
  $('recovery-dialog').close(); recoveryReady = true;
  try { await flushRecovery(); } catch(error) { showError(error); }
  finally { await finishStartup(); }
};
$('recovery-dialog').addEventListener('cancel', event => event.preventDefault());
$('examples-section').hidden = !startup.verify;
window.workspaceFiles.onFilesPending(receiveOpenFiles);
for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('close', drainOpenFiles);
$('default-markdown').onclick = async () => {
  try {
    unwrap(await window.workspaceFiles.openDefaultApps());
    $('status').textContent = '请在 Windows 默认应用中搜索 .md，选择 SuperMarkdown，并确认为默认打开方式。';
  } catch (error) { showError(error); }
};

async function finishStartup() {
  if(incomingReady||startupFinishing)return;
  startupFinishing=true;
  const warnings=[];
  const progress=$('session-startup-dialog');
  try{
    if(startup.recoveryError) warnings.push(startup.recoveryError+'；本次跳过自动会话恢复。');
    else if(!startup.verify&&startup.preferences?.startupSession==='restore'&&typeof window.workspaceFiles.sessionOpenTab==='function'){
      progress.showModal();
      const snapshot=unwrap(await window.workspaceFiles.sessionLoad());
      if(snapshot){
        capture();secondary?.capture();
        const existing=new Map(documents.map(item=>[item.key,item]));
        const restored=await restoreNamedSession({
          snapshot,existing,
          open:key=>window.workspaceFiles.sessionOpenTab(key).then(unwrap),
          make:(file,tab)=>{
            const item=createDocument(file.name,file.content,file.kind,file.key,file);
            item.mode=file.kind==='text'?'text':tab.mode==='source'?'source':'visual';
            return item;
          },
          progress:(done,total)=>{$('session-startup-progress').textContent='正在恢复标签 '+done+' / '+total+'…';},
        });
        warnings.push(...restored.warnings);
        // No reads or edits to existing recovered draft buffers.
        documents.splice(0,documents.length,...restored.documents);
        const plan=planRestoredLayout(snapshot,documents);
        activeIndex=documents.findIndex(item=>item.key===plan.leftKey);
        activePane='left';mode=doc()?.mode||'visual';layout=plan.layout;
        if(layout==='sync'&&doc()){mode='visual';doc().mode='visual';}
        $('layout-mode').value=layout;$('editors').dataset.layout=layout;
        secondary.bind(plan.rightKey,plan.rightMode);
        activePane=plan.activePane;
        render({focus:false});
        if(snapshot.folder){
          try{
            const folder=unwrap(await window.workspaceFiles.sessionOpenFolder());
            if(folder)applyFolder(folder,{reveal:false});
          }catch(error){warnings.push('工作文件夹：'+error.message);}
        }
        // Preserve the explicitly saved browsing folder until the next
        // real document/pane switch; invalidate any previous async follower.
        if(rootFolder)folderFollower.browse();
      }
    }
  }catch(error){warnings.push('会话恢复失败：'+error.message);}
  finally{
    if(progress.open)progress.close();
    startupFinishing=false;incomingReady=true;
    if(!rootFolder)await folderFollower.follow(true);
    try{await drainOpenFiles();}catch(error){warnings.push(error.message);}
    if(warnings.length){
      const notice=$('session-startup-notice');
      $('session-startup-details').textContent=warnings.join('\n');
      notice.hidden=false;
    }
    resolveReady();
  }
}
$('session-startup-dialog').addEventListener('cancel',event=>event.preventDefault());
$('session-startup-dismiss').onclick=()=>{$('session-startup-notice').hidden=true;};

let sessionCloseFailure = null;
async function saveClosingSession() {
  await recentHistory?.flush();
  await workbench?.flushPreferences?.().catch(showError);
  if (startup.verify || typeof window.workspaceFiles.sessionSave !== 'function') return;
  const request = captureSession({documents, folder: rootFolder?.path, left: doc()?.key,
    right: secondary?.key, rightMode: secondary?.mode, layout, activePane});
  const fingerprint = JSON.stringify(request);
  // Optional metadata must not permanently prevent normal exit. A second
  // close of the same session explicitly proceeds after the visible warning.
  if (sessionCloseFailure === fingerprint) return;
  try { unwrap(await window.workspaceFiles.sessionSave(request)); sessionCloseFailure = null; }
  catch (error) {
    sessionCloseFailure = fingerprint;
    throw new Error('会话记录保存失败，原记录保留：'+error.message+'。再次关闭可继续退出（不保存本次会话）。');
  }
}
window.workspaceFiles.onCloseRequested(async () => {
  if (!incomingReady || startupFinishing || document.querySelector('dialog[open]') || closingTabs) return;
  try {
    if (await closeDocuments(documents.map(item => item.key), {beforeRemove: saveClosingSession})) { await flushRecovery(); unwrap(await window.workspaceFiles.approveClose()); }
  } catch (error) { showError(error); }
});
if (!startup.verify) {
  window.addEventListener('focus', () => scanExternalFiles(true));
  setInterval(() => { if (!document.hidden) scanExternalFiles(); }, 2500);
}
document.addEventListener('pointerdown', event => { for (const id of ['tab-menu', 'file-menu']) if (!$(id).contains(event.target)) $(id).hidden = true; });
$('tab-menu').addEventListener('keydown', event => {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const items = [...$('tab-menu').querySelectorAll('button:not(:disabled)')];
  const index = items.indexOf(document.activeElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
  items[next]?.focus();
});
$('choose-folder').onclick = chooseFolder;
$('refresh-folder').onclick = refreshFolder;
$('new-markdown').onclick = () => promptNewMarkdown('');
function canRenameFiles() {
  return recoveryReady && !recoveryFailure && !closingTabs && !incomingBusy && !scanning
    && !pendingOpens && !droppedRequests.length && !composing && !secondary?.composing && !imagePickerBusy && !htmlExportBusy
    && !documents.some(item => item.saving || imagePasteBusy.has(item) || imageDropBusy.has(item));
}
// Recycle operations intentionally require closed documents. Retain old
// assets and never offer permanent deletion in the first implementation.
async function loadOperationImpact(source) {
  try {
    if (!engine || typeof window.workspaceFiles.referenceInventory !== 'function') return unavailableOperationImpact();
    const inventory = unwrap(await window.workspaceFiles.referenceInventory(source.root));
    const parsed = collectWorkspaceReferences(inventory.documents, text => engine.vditor.lute.Md2HTML(text));
    const checked = unwrap(await window.workspaceFiles.checkWorkspaceReferences({root:source.root,groups:parsed.groups}));
    capture(); secondary?.capture();
    return summarizeOperationImpact(inventory,parsed,checked,source.id,documents.filter(isDirty).length);
  } catch { return unavailableOperationImpact(); }
}
let recycleSession = null, recycleBusy = false;
const recycleDialog = $('recycle-dialog');
const recycleSelect = $('recycle-record');
const recycleConfirm = $('recycle-confirm');
const recycleImpactAck = $('recycle-impact-ack');
const recycleImpactRow = $('recycle-impact-row');
const recycleImpactReport = $('recycle-impact-report');
const recycleOpenKeys = () => documents.flatMap(item => item.file?.key ? [item.file.key] : []);
recycleDialog.addEventListener('cancel', event => { if (recycleBusy) event.preventDefault(); });
$('recycle-cancel').onclick = () => { if (!recycleBusy) recycleDialog.close(); };
const recycleCanConfirm = () => recycleDialog.open && !recycleBusy && Boolean(recycleSession && (recycleSession.id
  ? recycleSession.preview && recycleSession.impactReady && (!recycleSession.requiresAck || recycleImpactAck.checked)
  : recycleSession.records?.has(recycleSelect.value)));
recycleSelect.onchange = recycleImpactAck.onchange = () => { recycleConfirm.disabled = !recycleCanConfirm(); };
async function openRecycle(source) {
  if (!source.root || !canRenameFiles() || document.querySelector('dialog[open]')) throw new Error('请先完成当前文件操作。');
  const session = { ...source, preview:null };
  recycleSession = session;
  recycleConfirm.disabled = true;
  recycleSelect.hidden = Boolean(source.id);
  recycleSelect.replaceChildren();
  recycleImpactAck.checked = false; recycleImpactRow.hidden = true; recycleImpactReport.textContent = '';
  $('recycle-error').textContent = '';
  $('recycle-description').textContent = source.id ? '检查文档状态…' : '读取回收记录…';
  recycleConfirm.textContent = source.id ? '确认移入回收站' : '恢复所选文档';
  recycleDialog.showModal();
  try {
    if (source.id) {
      const preview = unwrap(await window.workspaceFiles.prepareFileRename(source));
      if (!recycleDialog.open || recycleSession !== session) return;
      if (recycleOpenKeys().includes(preview.key)) throw new Error('请先保存并关闭该文件的标签页。');
      session.preview = preview;
      $('recycle-description').textContent = '将 ' + source.id + ' 移入当前工作区的回收站。原图片目录保留，其他文档的链接可能失效。可恢复，不永久删除。';
      recycleImpactReport.textContent = '正在检查工作区引用影响…';
      const impact = await loadOperationImpact(source);
      if (!recycleDialog.open || recycleSession !== session) return;
      session.impactReady = true; session.requiresAck = impact.requiresAck;
      recycleImpactReport.textContent = impact.text;
      recycleImpactRow.hidden = !impact.requiresAck;
      recycleConfirm.disabled = !recycleCanConfirm();
    } else {
      const result = unwrap(await window.workspaceFiles.listRecycledDocuments(source.root));
      if (!recycleDialog.open || recycleSession !== session) return;
      session.records = new Map(result.records.map(record => [record.token, {...record}]));
      for (const record of result.records) {
        const option = document.createElement('option');
        option.value = record.token;
        const kind = {delete:'删除',rename:'重命名备份',move:'移动备份'}[record.kind] || '删除';
        option.textContent = '[' + kind + '] ' + record.id + (record.successorId ? ' → ' + record.successorId : '') + ' · ' + new Date(record.createdAt * 1000).toLocaleString();
        recycleSelect.append(option);
      }
      $('recycle-description').textContent = (result.records.length ? '恢复到原位置，禁止覆盖已有文件；迁移后的新文档不会删除或回退。' : '没有可恢复文档。') + (result.incomplete ? ' 部分记录未读取（异常记录 ' + (result.invalidCount || 0) + ' 项），请保留回收目录。' : '');
      recycleConfirm.disabled = !result.records.length;
    }
  } catch (error) { if (recycleDialog.open && recycleSession === session) $('recycle-error').textContent = error.message; }
}
recycleConfirm.onclick = async () => {
  const session = recycleSession;
  if (!session || recycleConfirm.disabled || !recycleCanConfirm()) return;
  const token = recycleSelect.value;
  const expected = session.records?.get(token);
  if (!session.id && !expected) return;
  recycleBusy = true; recycleConfirm.disabled = true; recycleSelect.disabled = true; recycleImpactAck.disabled = true; $('recycle-cancel').disabled = true;
  try {
    if (!canRenameFiles()) throw new Error('文件状态已变化。');
    await flushRecovery();
    if (!canRenameFiles()) throw new Error('文件状态已变化。');
    if (!recycleDialog.open || recycleSession !== session) throw new Error('操作已取消，请重新确认。');
    const openKeys = recycleOpenKeys();
    if (session.id && openKeys.includes(session.preview.key)) throw new Error('请先关闭该文件的标签页。');
    const record = session.id
      ? unwrap(await window.workspaceFiles.recycleDocument({root:session.root,id:session.id,revision:session.preview.revision,openKeys}))
      : unwrap(await window.workspaceFiles.restoreRecycledDocument({root:session.root,token,expected,openKeys}));
    // The native operation has committed; never offer a second confirmation
    // for the same record even if the directory refresh fails.
    try { if (rootFolder?.path === session.root) await refreshFolder(); }
    finally { recycleDialog.close(); }
    $('status').textContent = (session.id ? '已移入回收站 · ' : '已恢复 · ') + record.id;
  } catch (error) {
    if (recycleDialog.open) $('recycle-error').textContent = error.message;
    else showError(error);
  } finally {
    recycleBusy = false; recycleSelect.disabled = false; recycleImpactAck.disabled = false; $('recycle-cancel').disabled = false;
    recycleConfirm.disabled = !recycleCanConfirm();
  }
};
const fileRename = bindFileRename({
  dialog: $('rename-file-dialog'), form: $('rename-file-form'), input: $('rename-file-name'),
  error: $('rename-file-error'), cancel: $('rename-file-cancel'), title: $('rename-file-title'),
  destination: $('move-file-directory'), destinationRow: $('move-file-destination'),
  inspectImpact: loadOperationImpact, impactReport: $('rename-impact-report'), impactAck: $('rename-impact-ack'), impactRow: $('rename-impact-row'),
  prepare: async request => {
    const preview = unwrap(await window.workspaceFiles.prepareFileRename(request));
    capture(); secondary?.capture();
    openRenameSnapshot(preview, documents, isDirty);
    return preview;
  },
  rename: request => window.workspaceFiles.renameFile(request).then(unwrap),
  previewAssets: request => window.workspaceFiles.previewAssetMigration(request).then(unwrap),
  renameAssets: request => window.workspaceFiles.renameAssetMigration(request).then(unwrap),
  canStart: () => canRenameFiles() && !document.querySelector('dialog[open]'),
  beforeRename: async preview => {
    if (!canRenameFiles()) throw new Error('请先完成当前文件操作。');
    capture(); secondary?.capture();
    openRenameSnapshot(preview, documents, isDirty);
    // Drain prior draft writes before changing a clean document's disk identity.
    await flushRecovery();
    if (!canRenameFiles()) throw new Error('文件操作状态已变化，请重试。');
    const item = openRenameSnapshot(preview, documents, isDirty);
    return { ...(item ? { documentKey: item.file.key } : {}),
      openKeys: documents.flatMap(entry => entry.file?.key ? [entry.file.key] : []) };
  },
  onSuccess: async (result, scope) => {
    if ('renamed' in result) { await applyAssetMigrationOutcome(result); return; }
    const item = documents.find(entry => entry.file?.key === result.oldKey);
    applyRenamedIdentity(item, result, secondary);
    secondary?.refresh();
    updateUI();
    try { if (rootFolder?.path === scope) { await refreshFolder(); await revealTreeEntry(result.id); } }
    catch (failure) { showError(new Error('文件已重命名，但目录刷新失败：' + failure.message)); return; }
    $('status').textContent = (result.moved ? '已移动 · ' : '已重命名 · ') + result.id;
  },
});
$('new-file-cancel').onclick = () => $('new-file-dialog').close();
$('new-file-form').onsubmit = async event => {
  event.preventDefault();
  const submit = $('new-file-form').querySelector('[type="submit"]'); submit.disabled = true;
  $('new-file-cancel').disabled = true;
  try {
    const file = unwrap(await window.workspaceFiles.createMarkdown({ directoryId: newFileDirectory, name: $('new-file-name').value, root: newFileRoot }));
    await refreshFolder(); await revealTreeEntry(file.id);
    $('new-file-dialog').close(); acceptFile(file, newFileSide);
  } catch (error) { $('new-file-error').textContent = error.message; }
  finally { submit.disabled = false; $('new-file-cancel').disabled = false; }
};
$('file-tree').oncontextmenu = event => { if (rootFolder) showFileMenu(event, { id: '', type: 'directory' }); };
$('folder-name').oncontextmenu = event => { if (rootFolder) showFileMenu(event, { id: '', type: 'directory' }); };
$('layout-mode').onchange = () => setLayout($('layout-mode').value);
$('close-right-pane').onclick = () => setLayout('single');
for (const side of ['left', 'right']) {
  $(`${side}-pane`).addEventListener('pointerdown', () => focusPane(side), true);
  $(`${side}-pane`).addEventListener('focusin', () => focusPane(side));
}
bindToolbarTooltip();
bindPaneDivider();
bindFileDrop({
  getActiveSide: () => layout === 'files' ? activePane : 'left',
  nativeDrop: Boolean(window.__TAURI__),
  onDropTarget: target => { lastDropTarget = { side: target.side, x: target.x, y: target.y, blocked: target.blocked }; },
  onError: showError,
  openFiles: async (files, side) => {
    const results = unwrap(await window.workspaceFiles.openDroppedFiles(files));
    droppedRequests.push(...results.map(result => ({ ...result, side })));
    await drainOpenFiles();
  },
});
for (const [id, files] of [['files-tab', true], ['outline-tab', false]]) {
  $(id).onclick = () => {
    $('files').hidden = !files; $('outline').hidden = files;
    $('files-tab').setAttribute('aria-selected', String(files));
    $('outline-tab').setAttribute('aria-selected', String(!files));
  };
}


$('parent-folder').onclick = async () => {
  const scope = rootFolder?.path; if (!scope) return;
  $('parent-folder').disabled = true;
  const navigation = folderFollower.browse();
  try { const folder = unwrap(await window.workspaceFiles.parentFolder(scope)); if (rootFolder?.path === scope && navigation === folderFollower.sequence) applyFolder(folder); }
  catch (error) { showError(error); }
  finally { $('parent-folder').disabled = !rootFolder || /^[A-Za-z]:[\\/]?$/.test(rootFolder.path) || rootFolder.path === '/'; }
};
let htmlExportBusy = false;
const printPreview = bindPrintPreview({ dialog: $('print-dialog'), frame: $('print-frame'),
  paper: $('print-paper'), margin: $('print-margin'), title: $('print-title'),
  note: $('print-note'), confirm: $('print-confirm'), close: $('print-close'), onError: showError,
  exportPdf: typeof window.workspaceFiles.exportPdf === 'function' ? async request => unwrap(await window.workspaceFiles.exportPdf(request)) : null });
async function exportCurrentHtml(intent = 'html') {
  const item = focusedDoc();
  if (!item || item.kind !== 'markdown' || htmlExportBusy || composing || secondary?.composing
    || (intent !== 'html' && document.querySelector('dialog[open]'))) return;
  htmlExportBusy = true;
  try {
    const right = activePane === 'right';
    const visual = (right ? secondary.mode : mode) === 'visual';
    const host = right ? secondary.source : source;
    const viewEngine = right ? secondary.editor : engine;
    let markdown = item.history.current.markdown;
    // Read a snapshot without capture(), history.record(), Save As or render().
    if (!visual) markdown = host.value.replace(/\r?\n/g, item.lineEnding || '\n');
    else if (right ? secondary.richDirty : richDirty) {
      markdown = preserveUnchangedTables(markdown, preserveProtectedBlocks(markdown, viewEngine.getValue())).replace(/\r?\n/g, item.lineEnding || '\n');
    }
    const snapshot = { markdown, title: item.name, documentKey: item.file?.key };
    const build = printOptions => buildStandaloneHtml({ ...snapshot,
      renderMarkdown: text => engine.vditor.lute.Md2HTML(text),
      readImage: request => window.workspaceFiles.readExportImage(request), highlight: window.hljs, printOptions, renderDiagram: renderMermaid,
    });
    if (intent !== 'html') {
      const exported = await build({paper:'A4',margin:'normal'});
      printPreview.open({ ...exported, title: snapshot.title, documentKey: snapshot.documentKey, intent });
      return;
    }
    const exported = await build(null);
    const target = unwrap(await window.workspaceFiles.exportHtml({ name: snapshot.title, documentKey: snapshot.documentKey, html: exported.html }));
    $('status').textContent = target ? '已导出 HTML：' + target + (exported.warnings.length ? ' · ' + exported.warnings.join(' ') : '') : '已取消 HTML 导出。';
  } catch (error) { showError(error); }
  finally { htmlExportBusy = false; }
}

let referenceAuditSequence = 0;
async function inspectWorkspaceReferences(root, focusId = null) {
  const dialog = $('reference-audit-dialog'), report = $('reference-audit-report');
  if (!root || !engine || !canRenameFiles() || document.querySelector('dialog[open]')) {
    showError(new Error('请先打开工作区并完成当前文件操作。')); return;
  }
  const sequence = ++referenceAuditSequence;
  const current = () => dialog.open && sequence === referenceAuditSequence;
  report.textContent = '正在读取已保存的 Markdown 文档…';
  dialog.showModal();
  try {
    const inventory = unwrap(await window.workspaceFiles.referenceInventory(root));
    if (!current()) return;
    const parsed = collectWorkspaceReferences(inventory.documents, text => engine.vditor.lute.Md2HTML(text));
    const checked = unwrap(await window.workspaceFiles.checkWorkspaceReferences({root,groups:parsed.groups}));
    if (current()) report.textContent = formatWorkspaceReferences(inventory,parsed,checked,focusId,documents.filter(item=>item.file || isDirty(item)).length);
  } catch (error) { if (current()) report.textContent = error.message || String(error); }
}
$('reference-audit-close').onclick = () => $('reference-audit-dialog').close();

let auditSequence = 0;
$('asset-audit-close').onclick = () => $('asset-audit-dialog').close();
async function inspectCurrentAssets() {
  const item = focusedDoc(), dialog = $('asset-audit-dialog');
  if (!item?.file || item.kind !== 'markdown' || !canRenameFiles() || document.querySelector('dialog[open]')) {
    showError(new Error('请先保存或打开 Markdown，并完成当前文件操作。')); return;
  }
  capture(); secondary?.capture();
  if (isDirty(item) || item.externalChanged || item.missing) {
    showError(new Error('请先保存或重新载入 Markdown，再检查磁盘图片资源。')); return;
  }
  const sequence = ++auditSequence;
  const key = item.file.key, revision = item.file.revision, markdown = item.savedText;
  $('asset-audit-document').textContent = item.name;
  $('asset-audit-report').textContent = '正在检查本地资源…';
  dialog.showModal();
  try {
    const refs = collectImageReferences(markdown, text => engine.vditor.lute.Md2HTML(text));
    const report = unwrap(await window.workspaceFiles.auditImageAssets({ documentKey: key, revision, paths: refs.paths }));
    if (dialog.open && sequence === auditSequence) $('asset-audit-report').textContent = formatAssetAudit(report, refs.truncated);
  } catch (failure) {
    if (dialog.open && sequence === auditSequence) $('asset-audit-report').textContent = failure.message || String(failure);
  }
}

const assetMigration = bindAssetMigration({
  dialog: $('asset-migration-dialog'), form: $('asset-migration-form'), input: $('asset-migration-name'),
  report: $('asset-migration-report'), cancel: $('asset-migration-cancel'),
  preview: request => window.workspaceFiles.previewAssetMigration(request).then(unwrap),
  copy: request => window.workspaceFiles.copyAssetMigration(request).then(unwrap),
  rename: request => window.workspaceFiles.renameAssetMigration(request).then(unwrap),
  beforeConfirm: async request => {
    const validate = () => {
      capture(); secondary?.capture();
      const item = documents.find(entry => entry.file?.key === request.documentKey);
      if (!canRenameFiles() || !item || isDirty(item) || item.missing || item.externalChanged
        || item.file.revision !== request.revision) throw new Error('文档状态已变化，请取消并重新预览。');
    };
    validate();
    if (request.rename) { await flushRecovery(); validate(); }
  },
  onSuccess: applyAssetMigrationOutcome,
});
async function applyAssetMigrationOutcome(target) {
    if (typeof target === 'string') {
      if (rootFolder) await refreshFolder();
      $('status').textContent = '已创建迁移副本 · ' + target;
      return;
    }
    if (!target.renamed) {
      if (rootFolder) await refreshFolder();
      $('status').textContent = target.warning || '已创建副本，原文档不变。';
      return;
    }
    const item = documents.find(entry => entry.file?.key === target.oldKey);
    if (item) {
      applyRenamedIdentity(item, target, secondary);
      item.file = { ...item.file, content: target.content };
      item.savedText = target.content;
      // Old undo snapshots refer to the old asset namespace. Starting a
      // new history is explicitly disclosed in the confirmation preview.
      item.history = new DocumentHistory(target.content);
      item.externalChanged = false; item.missing = false; item.saveError = '';
      if (item === doc()) render({ focus: false });
      secondary?.refresh({ force: true });
      updateUI();
    }
    if (rootFolder) await refreshFolder();
    const message = (target.moved ? '已移动 · ' : '已重命名 · ') + target.path + ' · 原文备份：' + target.backupPath;
    $('status').textContent = message;
    // Keep a copyable record even if a later editor-state refresh updates
    // the transient status bar. The actual backup also remains on disk.
    $('status').title = message;
}
function migrateCurrentAssets() {
  const item = focusedDoc();
  if (!item?.file || item.kind !== 'markdown' || !canRenameFiles() || document.querySelector('dialog[open]')) {
    showError(new Error('请先保存或打开 Markdown，并完成当前文件操作。')); return;
  }
  capture(); secondary?.capture();
  if (isDirty(item) || item.externalChanged || item.missing) {
    showError(new Error('请先保存或重新载入 Markdown，再迁移图片。')); return;
  }
  const name = item.name.replace(/(\.[^.]+)$/, ' - 副本$1');
  assetMigration.open({ documentKey: item.file.key, revision: item.file.revision, rename: false,
    openKeys: documents.flatMap(entry => entry.file?.key ? [entry.file.key] : []) }, name);
}

const captureBoth = () => { capture(); secondary?.capture(); };
encodingMenu = bindEncodingMenu({ current: focusedDoc, capture: captureBoth, isDirty,
  convert: (item, format) => saveDocument(item, false, format),
  reload: async (item, encoding) => { const file = unwrap(await window.workspaceFiles.reloadEncoding({ key: item.file.key, encoding })); applyDisk(item, file); await flushRecovery(); }, onError: showError });
comparison = bindComparison({ pair: () => layout === 'files' ? [doc(), secondary?.document] : [], capture: captureBoth, onError: showError });
recentHistory = bindRecentHistory({ host: window.workspaceFiles, dialog: $('recent-dialog'), list: $('recent-list'),
  note: $('recent-note'), clear: $('recent-clear'), close: $('recent-close'), onError: showError,
  accept: result => acceptExternal(result) });
workbench = bindWorkbench({ preferences: startup.preferences, setMode, setLayout,
  getEditor: () => (activePane === 'right' ? $('right-source') : source).codeEditor,
  getDocument: focusedDoc, getMode: () => activePane === 'right' ? secondary?.mode : mode,
  compareFiles: () => comparison.open(), canCompare: () => !$('compare-files').disabled,
  getLayout: () => layout, closeCurrent: () => focusedDoc() && closeDocuments([focusedDoc().key]),
  exportHtml: exportCurrentHtml, inspectAssets: inspectCurrentAssets, migrateAssets: migrateCurrentAssets, renameCurrent: () => { const item = focusedDoc(); if (item?.file) return fileRename.open({ id: item.file.id, root: item.file.root }).catch(showError); },
  moveCurrent: () => { const item = focusedDoc(); if (item?.file) return fileRename.open({ id: item.file.id, root: item.file.root }, true).catch(showError); },
  printDocument: () => exportCurrentHtml('print'), exportPdf: () => exportCurrentHtml('pdf'),
  openRecent: () => recentHistory.open(),
  findCurrent: () => findPanel?.open(), replaceCurrent: () => findPanel?.openReplace(), onError: showError });

findPanel = bindFindPanel({
  prepareReplace: () => {
    const item = focusedDoc();
    if (!item || item.saving || composing || secondary?.composing) return false;
    // 同篇 Markdown 左可视/右源码的同步布局，替换始终从右侧源码执行。
    if (layout === 'sync' && activePane === 'left') focusPane('right');
    else if (activePane === 'right' && item.kind === 'markdown' && secondary?.mode === 'visual') secondary.setMode('source');
    else if (activePane === 'left' && item.kind === 'markdown' && mode === 'visual') setMode('source');
    return (activePane === 'right' ? secondary?.mode : mode) !== 'visual';
  },
  applyReplace: ({ key, side, expected, text, caret }) => {
    const item = focusedDoc();
    const right = activePane === 'right';
    const host = right ? secondary?.source : source;
    if (!item || item.key !== key || side !== (right ? 'right' : 'left')
      || item.saving || composing || secondary?.composing
      || (right ? secondary?.mode : mode) === 'visual') return false;
    // 捕获此前输入，再以当前缓冲区快照做乐观检查，拒绝在旧偏移上替换。
    capture(); secondary?.capture();
    const original = item.history.current.markdown.replace(/\r\n?/g, '\n');
    if (host?.value !== expected || original !== expected || text === expected) return false;
    const normalized = text.replace(/\r\n?/g, '\n');
    const lineEnding = item.lineEnding || '\n';
    const updated = normalized.replace(/\n/g, lineEnding);
    const rawCaret = normalized.slice(0, caret).replace(/\n/g, lineEnding).length;
    // group=null + 两侧 closeGroup：无论是否连续输入，全部替换独占一条 Undo。
    item.history.closeGroup();
    if (!item.history.record(updated, rawCaret, null)) return false;
    item.history.closeGroup();
    if (right) {
      secondary.state.caret = rawCaret;
      secondary.refresh({ force: true });
      if (item === doc()) render({ focus: false });
      else updateUI();
    } else {
      render({ focus: false });
    }
    scheduleRecovery();
    return true;
  },
  getContext: () => {
    const item = focusedDoc();
    if (!item) return null;
    const right = activePane === 'right' && Boolean(secondary);
    const currentMode = right ? secondary.mode : mode;
    return {
      key: item.key, side: right ? 'right' : 'left', mode: currentMode,
      source: right ? secondary.source : source,
      root: currentMode === 'visual' ? (right ? secondary.root : richRoot()) : null,
      focus: () => {
        if (right) secondary.focus();
        else if (currentMode === 'visual') engine?.focus();
        else source.focus();
      },
    };
  },
  onError: showError,
});

const cdn = new URL(window.__TAURI__ ? './vendor/vditor' : '../../node_modules/vditor', location.href).href;
function bindEditorControls(root = richRoot(), viewEngine = engine, getDocument = doc, side = 'left') {
  bindRichCopy(root);
  root.addEventListener('pointerdown', () => root.parentElement.classList.remove('outline-navigation'), true);
  root.addEventListener('keydown', () => root.parentElement.classList.remove('outline-navigation'), true);
  for (const name of ['mouseover', 'focusin']) root.addEventListener(name, event => {
    const anchor = event.target.closest?.('a[href]');
    if (anchor && root.contains(anchor)) previewLink(anchor, event, getDocument()?.key);
  });
  root.addEventListener('mousemove', event => {
    if (linkAnchor?.contains(event.target)) {
      linkPoint = { x: event.clientX, y: event.clientY };
      positionLinkPreview();
    }
  });
  for (const name of ['mouseout', 'focusout']) root.addEventListener(name, event => {
    if (linkAnchor?.contains(event.target) && !linkAnchor.contains(event.relatedTarget)) clearLinkPreview();
  });
  root.addEventListener('scroll', clearLinkPreview, { passive: true });
  window.addEventListener('blur', clearLinkPreview);
  window.addEventListener('resize', clearLinkPreview);
  root.addEventListener('click', event => {
    const anchor = event.target.closest?.('a[href]');
    if (anchor && root.contains(anchor)) {
      event.preventDefault(); event.stopImmediatePropagation(); hideFloatingMenu(viewEngine); clearLinkPreview();
      activateLink({ href: anchor.getAttribute('href'), fromKey: getDocument()?.key }, side);
    } else root.parentElement.classList.remove('outline-navigation');
  }, true);
  const popover = viewEngine.vditor.wysiwyg.popover;
  let scheduled = false;
  const place = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      if (getComputedStyle(popover).display === 'none') return;
      const selection = getSelection();
      const element = selection.anchorNode?.nodeType === Node.ELEMENT_NODE ? selection.anchorNode : selection.anchorNode?.parentElement;
      const block = element?.closest('table,h1,h2,h3,h4,h5,h6,blockquote,pre');
      if (!block || !root.contains(block)) return;
      const pane = root.getBoundingClientRect();
      const parent = root.parentElement.getBoundingClientRect();
      const anchor = block.getBoundingClientRect();
      const menu = popover.getBoundingClientRect();
      let top = anchor.top - menu.height - 8;
      if (top < pane.top + 8) top = (element.closest('tr') || block).getBoundingClientRect().bottom + 8;
      top = Math.max(pane.top + 8, Math.min(top, pane.bottom - menu.height - 8));
      const left = Math.max(pane.left + 8, Math.min(anchor.left, pane.right - menu.width - 8));
      const nextTop = top - parent.top; const nextLeft = left - parent.left;
      if (Math.abs(parseFloat(popover.style.top) - nextTop) > .5 || !popover.style.top) popover.style.top = `${nextTop}px`;
      if (Math.abs(parseFloat(popover.style.left) - nextLeft) > .5 || !popover.style.left) popover.style.left = `${nextLeft}px`;
    });
  };
  new MutationObserver(place).observe(popover, { attributes: true, attributeFilter: ['style'], childList: true, subtree: true });
  new ResizeObserver(place).observe(popover);
  root.addEventListener('scroll', place);
  window.addEventListener('resize', place);
}
$('rich').replaceChildren();
engine = new Vditor('rich', {
  cdn, lang: 'zh_CN', mode: 'wysiwyg', height: '100%', icon: '',
  value: startup.verify ? sample : '', cache: { enable: false }, undoDelay: 200,
  link: { isOpen: false },
  toolbar: ['headings', 'bold', 'italic', 'strike', '|', 'list', 'ordered-list', 'check', '|', 'quote', 'line', 'inline-code', 'code', 'link', 'table'],
  preview: {
    mode: 'editor', hljs: { enable: false }, actions: [],
    markdown: { codeBlockPreview: false, mathBlockPreview: true, inlineMath: true, autoSpace: false, fixTermTypo: false },
  },
  input: () => { if (!loading && !composing && mode === 'visual') { richDirty = true; capture(); updateUI(); } },
  after: () => {
    performance.mark('sm-primary-ready');
    render(); bindEditorControls();
    secondary = new SecondaryPane({
      cdn, getDocument: key => documents.find(item => item.key === key),
      onFocus: () => focusPane('right'),
      onChange: item => { if (doc()?.key === item.key) render({ focus: false }); else updateUI(); },
      onState: updateUI, onError: showError,
      onReady: (root, viewEngine) => bindEditorControls(root, viewEngine, () => secondary.document, 'right'),
    });
    secondary.ready.then(async () => {
      performance.mark('sm-secondary-ready');
      if (startup.drafts.length) {
        $('recovery-message').textContent = `上次留下了 ${startup.drafts.length} 篇未保存的文档，是否恢复？`;
        $('recovery-dialog').showModal();
        // The window is ready for the draft decision, but incoming file
        // processing and session restoration remain gated.
        resolveReady();
      } else await finishStartup();
    }).catch(showError);
  },
});

window.startupSmokeCheck = async () => {
  const checks = [], check = (name, passed) => checks.push({ name, passed: Boolean(passed) });
  check('正常启动显示空状态并隐藏验证示例', documents.length === 0 && !$('empty-state').hidden && $('examples-section').hidden);
  newDocument(); setMode('source');
  source.value = '# 正常启动写作\n'; source.dispatchEvent(new InputEvent('input', { bubbles: true }));
  check('正常启动路径可新建并保存文档', await saveDocument() && !isDirty(doc()));
  check('保存结果实际可重新打开', (await window.workspaceFiles.inspect(doc().file.key)).content === '# 正常启动写作\n');
  return { checks };
};

window.prepareRecoveryCheck = async () => {
  await chooseFolder(); await openWorkspaceFile('README.MD'); setMode('source');
  source.value += '\n已命名文档的跨进程草稿\n'; source.dispatchEvent(new InputEvent('input', { bubbles: true }));
  newDocument(); setMode('source');
  source.value = '# 未命名跨进程恢复\n'; source.dispatchEvent(new InputEvent('input', { bubbles: true }));
  await flushRecovery(); return { prepared: true };
};
window.verifyRecoveryCheck = async () => {
  const checks = [], check = (name, passed) => checks.push({ name, passed: Boolean(passed) });
  check('重新启动进程后主动提示恢复未保存文档', $('recovery-dialog').open && startup.drafts.length === 2);
  $('recovery-restore').click();
  const named = documents.find(item => item.history.current.markdown.includes('已命名文档的跨进程草稿'));
  const untitled = documents.find(item => item.history.current.markdown.includes('未命名跨进程恢复'));
  check('恢复有名和未命名文档，保留未保存状态', named && untitled && isDirty(named) && isDirty(untitled));
  check('恢复不会擅自改写原磁盘文件', named && !(await window.workspaceFiles.inspect(named.file.key)).content.includes('跨进程草稿'));
  check('跨进程恢复后的两篇文档都能继续保存', named && untitled && await saveDocument(named) && await saveDocument(untitled));
  return { checks };
};

window.runPrototypeChecks = async () => {
  let fixtureScope;
  const openFixtureFile = id => openWorkspaceFile(id, 'left', fixtureScope);
  const checks = [];
  const check = (name, passed) => checks.push({ name, passed: Boolean(passed) });
  check('真实可视编辑区域已载入', richRoot().isContentEditable);
  check('本地工具栏图标正常载入', document.getElementById('vditor-icon-bold'));
  check('标题、粗体和表格由编辑器实际渲染', richRoot().querySelector('h1') && richRoot().querySelector('strong') && richRoot().querySelectorAll('table td').length === 6);
  const original = doc().history.current.markdown;
  setMode('source');
  check('进入源码模式不改写正文', source.value === original);
  setMode('visual');
  check('无编辑往返不改写正文', doc().history.current.markdown === original);

  // 用实际 contenteditable 输入通道编辑，而不是只操作历史模型。
  const paragraph = [...richRoot().querySelectorAll('p')].find(node => node.textContent.includes('这是一份'));
  const range = document.createRange();
  range.selectNodeContents(paragraph); range.collapse(false);
  getSelection().removeAllRanges(); getSelection().addRange(range);
  document.execCommand('insertText', false, '中文编辑验证');
  await sleep(350);
  capture();
  const richVersion = doc().history.current.markdown;
  check('可视编辑真实输入进入共享文档', richVersion.includes('中文编辑验证'));
  setMode('source');
  source.value += '\n源码追加内容\n';
  source.setSelectionRange(source.value.length, source.value.length);
  source.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '源码追加内容' }));
  const sourceVersion = doc().history.current.markdown;
  setMode('visual');
  check('源码修改显示于可视编辑区域', richRoot().textContent.includes('源码追加内容'));
  undo(); check('跨模式撤销源码编辑', doc().history.current.markdown === richVersion);
  undo(); check('继续撤销可视编辑', doc().history.current.markdown === original);
  redo(); redo(); check('跨模式重做两次编辑', doc().history.current.markdown === sourceVersion);
  undo();
  setMode('source');
  source.value += '\n分支修改\n'; source.dispatchEvent(new InputEvent('input', { bubbles: true }));
  check('撤销后新编辑清除旧重做分支', !doc().history.canRedo);
  selectDocument(1); selectDocument(0);
  check('标签页切换保留修改', doc().history.current.markdown.includes('分支修改'));

  selectDocument(1); setMode('visual');
  const output = engine.getValue();
  const mermaidRaw = '~~~mermaid\nflowchart LR\n  A[开始] --> B[完成]  \n~~~';
  const mathRaw = '$$\nx  =  y + 1  \n$$';
  const observations = {
    nativeMermaidPreservedExactly: output.includes(mermaidRaw),
    nativeMathPreservedExactly: output.includes(mathRaw),
    nativeRoundTrip: output,
    caretMapping: '仅为普通段落的文本定位；重复文本、复杂格式和完整选区尚未验证',
    chineseIME: '实际中文输入法的候选、组合及撤销行为尚需人工验证；自动检查仅覆盖中文文本输入',
  };
  const ordinary = [...richRoot().querySelectorAll('p')].find(node => node.textContent.includes('编辑这一段'));
  const compatibilityRange = document.createRange();
  compatibilityRange.selectNodeContents(ordinary); compatibilityRange.collapse(false);
  getSelection().removeAllRanges(); getSelection().addRange(compatibilityRange);
  document.execCommand('insertText', false, '追加正文');
  await sleep(350); capture();
  check('编辑普通正文成功，原始 Mermaid 围栏和行尾空格保留', doc().history.current.markdown.includes('追加正文') && doc().history.current.markdown.includes(mermaidRaw));
  check('编辑普通正文后，公式片段原样保留', doc().history.current.markdown.includes(mathRaw));
  setMode('source'); setMode('visual');
  check('有保护片段时跨模式往返保持原文', doc().history.current.markdown.includes(mermaidRaw) && doc().history.current.markdown.includes(mathRaw));
  check('普通代码块内的公式示例不被当作独立公式', protectedBlocks('```text\n$$\nx=1\n$$\n```').length === 0);
  const beforeRemoval = doc().history.current.markdown;
  richRoot().querySelector('code.language-mermaid').closest('.vditor-wysiwyg__block').remove();
  richRoot().dispatchEvent(new InputEvent('input', { bubbles: true })); capture();
  check('可视模式删除保护片段时保留原文并提示源码编辑', doc().history.current.markdown === beforeRemoval && $('status').textContent.includes('源码模式'));
  selectDocument(2);
  const start = performance.now(); render();
  const renderCallMilliseconds = Math.round(performance.now() - start);
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  observations.textSample = { characters: suggestedScale.length, renderCallMilliseconds, scope: '已载入编辑器的同步渲染调用，仅文字样本，非首次打开、输入延迟或完整性能验收' };
  selectDocument(0);
  documents[0].history = new DocumentHistory(sample);
  mode = 'visual'; render();
  await sleep(350);
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  check('验证结束已恢复干净的示例文档', doc().history.current.markdown === sample && !richRoot().textContent.includes('中文编辑验证'));
  await chooseFolder(); fixtureScope = rootFolder.path;
  const listed = [...$('file-tree').querySelectorAll('[data-file-id]')].map(button => button.dataset.fileId);
  check('真实目录列出 Markdown、TXT、代码、未知扩展名及无扩展名文本', ['README.MD', 'notes.txt', 'main.js', 'custom.xyz', 'LICENSE'].every(id => listed.includes(id)));
  check('二进制文件不会作为文本列出', !listed.includes('image.bin'));
  const nested = $('file-tree').querySelector('[data-directory-id="nested"]');
  nested.open = true;
  for (let i = 0; i < 40 && !nested.querySelector('[data-file-id]'); i++) await sleep(25);
  check('展开真实子文件夹后列出文本文件', nested.querySelector('[data-file-id="nested/说明.txt"]'));
  await openFixtureFile('README.MD');
  check('Markdown 文件首次打开默认可视编辑，大小写扩展名均识别', doc().kind === 'markdown' && mode === 'visual' && richRoot().querySelector('h1')?.textContent === '文件夹里的 Markdown');
  const markdownIndex = activeIndex;
  const count = documents.length;
  await openFixtureFile('README.MD');
  check('重复点击真实文件复用标签页', documents.length === count);
  await openFixtureFile('notes.txt');
  const textIndex = activeIndex;
  check('TXT 使用纯文本，Markdown 标记保持字面显示', mode === 'text' && source.value === '# 纯文本标题\n**不是加粗**\n' && $('rich').hidden && $('mode-controls').hidden);
  capture();
  check('仅查看 CRLF 文本不会产生修改或改变换行', !doc().history.canUndo && doc().history.current.markdown === '# 纯文本标题\r\n**不是加粗**\r\n');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', ctrlKey: true, shiftKey: true, bubbles: true }));
  check('纯文本文件不能误切为 Markdown 编辑', mode === 'text');
  source.value += '本次窗口中的修改\n';
  source.setSelectionRange(source.value.length, source.value.length);
  source.dispatchEvent(new InputEvent('input', { bubbles: true }));
  const textEdited = doc().history.current.markdown;
  undo(); check('纯文本编辑可撤销且保留原始换行', doc().history.current.markdown === '# 纯文本标题\r\n**不是加粗**\r\n');
  redo(); check('纯文本编辑可重做', doc().history.current.markdown === textEdited);
  selectDocument(markdownIndex); selectDocument(textIndex);
  check('两类标签页切换保留纯文本模式与修改', mode === 'text' && source.value.includes('本次窗口中的修改'));
  await refreshFolder();
  check('刷新目录保留已打开的文档和修改', mode === 'text' && doc().history.current.markdown === textEdited && $('file-tree').querySelector('[data-file-id="main.js"]'));
  await openFixtureFile('main.js');
  check('代码文件按普通文本显示，不经过 Markdown 排版', mode === 'text' && source.value.includes('"**不渲染**"') && $('outline').textContent.includes('纯文本文件'));
  await openFixtureFile('page.html');
  check('HTML 文件仅按文本显示，不执行其中的脚本', mode === 'text' && source.value.startsWith('<script>') && !window.__fileExecuted);
  await openFixtureFile('custom.xyz');
  check('未知扩展名的可解码文本可以打开', mode === 'text' && source.value.includes('不依赖文本扩展名'));
  await openFixtureFile('LICENSE');
  check('无扩展名的文本可以打开', mode === 'text' && source.value.includes('无扩展名'));
  await openFixtureFile('nested/说明.txt');
  check('UTF-16 中文文本可正常读取且移除编码标记', source.value === '带 BOM 的中文文本\n' && doc().file.encoding === 'utf-16le');
  await openFixtureFile('legacy.txt');
  check('GBK 兼容文本可正常读取', source.value === '中文\n' && doc().file.encoding === 'gb18030');
  check('读取接口拒绝二进制内容', (await window.workspaceFiles.read('image.bin'))?.error);
  check('读取接口限制在所选文件夹内', (await window.workspaceFiles.read('../outside.txt'))?.error);
  await openFixtureFile('README.MD');
  await sleep(250);
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  return { versions: { vditor: engine.version, chromium: navigator.userAgent }, checks, observations };
};
