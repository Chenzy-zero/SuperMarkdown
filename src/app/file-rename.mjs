// Keep the source and its revision tied to one modal session, including
// cancellation while preflight is pending. Migrate a clean open identity only.
export function openRenameSnapshot(preview, documents, isDirty) {
  const item = documents.find(doc => doc.file?.key === preview.key);
  if (!item) {
    if (preview.registered) throw new Error('文件曾在本次会话打开，请重新打开后再重命名。');
    return null;
  }
  if (!preview.registered || item.key !== preview.key || item.file.revision !== preview.revision
      || isDirty(item) || item.saving || item.missing || item.externalChanged) {
    throw new Error('文档有未保存修改或磁盘状态已变化，请先保存、重新载入或取消重命名。');
  }
  return item;
}

export function applyRenamedIdentity(item, result, secondary) {
  if (!item) return;
  const old = item.key;
  const oldId = item.file.id;
  const directory = oldId.includes('/') ? oldId.slice(0, oldId.lastIndexOf('/') + 1) : '';
  item.key = result.key;
  item.name = result.name;
  item.file = { ...item.file, key: result.key, name: result.name, path: result.path,
    id: directory + result.name, revision: result.revision };
  if (secondary) {
    const view = secondary.states.get(old);
    if (view) { secondary.states.set(result.key, view); secondary.states.delete(old); }
    if (secondary.key === old) secondary.key = result.key;
  }
}
export function bindFileRename({ dialog, form, input, error, cancel, prepare, rename, canStart, beforeRename = async () => ({}), onSuccess }) {
  const submit = form.querySelector('[type="submit"]');
  let session = null, busy = false;
  const enable = value => { input.disabled = !value; submit.disabled = !value; };
  dialog.addEventListener('close', () => { if (!dialog.open) session = null; });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  cancel.onclick = () => { if (!busy) dialog.close(); };
  form.onsubmit = async event => {
    event.preventDefault();
    const active = session;
    if (busy || !active?.revision || !dialog.open) return;
    const name = input.value;
    busy = true; enable(false); cancel.disabled = true; error.textContent = '';
    try {
      const extra = await beforeRename(active.preview);
      const result = await rename({ ...active.source, name, revision: active.revision, ...extra });
      // The native rename is committed; never offer retry if UI refresh fails.
      try { await onSuccess(result, active.source.root); }
      finally { dialog.close(); }
    } catch (failure) {
      error.textContent = failure.message || String(failure);
    } finally {
      busy = false; cancel.disabled = false;
      enable(dialog.open && session === active);
    }
  };
  return {
    async open(source) {
      if (busy || !canStart()) throw new Error('请先完成当前文件操作或草稿恢复。');
      const active = { source: { ...source }, revision: null };
      session = active; error.textContent = ''; input.value = ''; enable(false);
      cancel.disabled = false; dialog.showModal();
      try {
        const result = await prepare(active.source);
        if (!dialog.open || session !== active) return;
        active.preview = result; active.revision = result.revision; input.value = result.name;
        enable(true); input.focus(); input.select();
      } catch (failure) {
        if (dialog.open && session === active) error.textContent = failure.message || String(failure);
      }
    },
  };
}
