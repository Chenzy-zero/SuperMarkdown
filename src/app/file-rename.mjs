// Keep the source and its revision tied to one modal session, including
// cancellation while preflight is pending. Never update an open document.
export function bindFileRename({ dialog, form, input, error, cancel, prepare, rename, canStart, onSuccess }) {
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
      const id = await rename({ ...active.source, name, revision: active.revision });
      dialog.close();
      await onSuccess(id, active.source.root);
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
        active.revision = result.revision; input.value = result.name;
        enable(true); input.focus(); input.select();
      } catch (failure) {
        if (dialog.open && session === active) error.textContent = failure.message || String(failure);
      }
    },
  };
}
