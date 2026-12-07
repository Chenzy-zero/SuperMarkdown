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
    id: result.moved ? result.id : directory + result.name, revision: result.revision,
    ...(result.moved ? { root: result.root, directory: result.directory } : {}) };
  if (secondary) {
    const view = secondary.states.get(old);
    if (view) { secondary.states.set(result.key, view); secondary.states.delete(old); }
    if (secondary.key === old) secondary.key = result.key;
  }
}
export function bindFileRename({ dialog, form, input, error, cancel, title, destination, destinationRow, prepare, rename, canStart, beforeRename = async () => ({}), previewAssets, renameAssets, inspectImpact, impactReport, impactAck, impactRow, onSuccess }) {
  const submit = form.querySelector('[type="submit"]');
  let session = null, busy = false;
  const enable = value => { if (impactAck) impactAck.disabled = !value; input.disabled = !value || Boolean(session?.move); submit.disabled = !value || Boolean(inspectImpact && (!session?.impactReady || (session?.requiresAck && !impactAck?.checked))); if (destination) destination.disabled = !value || !session?.move; };
  const needsPlan = active => Boolean(active?.preview?.requiresAssets || (active?.move && active?.preview?.requiresLinkRewrite));
  const resetPlan = () => { if (session) session.plan = null; submit.textContent = needsPlan(session) ? '预览迁移方案' : session?.move ? '确认移动' : '确认重命名'; };
  input.oninput = () => { resetPlan(); error.textContent = ''; };
  if (impactAck) impactAck.onchange = () => { if (session?.impactReady && !busy) enable(true); };
  if (destination) destination.oninput = input.oninput;
  dialog.addEventListener('close', () => { if (!dialog.open) session = null; });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  cancel.onclick = () => { if (!busy) dialog.close(); };
  form.onsubmit = async event => {
    event.preventDefault();
    const active = session;
    if (busy || !active?.ready || !active.revision || !dialog.open || (inspectImpact && (!active.impactReady || (active.requiresAck && !impactAck?.checked)))) return;
    const name = input.value;
    const targetDirectory = active.move ? (destination.value === '.' ? '' : destination.value) : undefined;
    busy = true; enable(false); cancel.disabled = true; error.textContent = '';
    try {
      const extra = await beforeRename(active.preview);
      if (!dialog.open || session !== active || input.value !== name ||
        (active.move && (destination.value === '.' ? '' : destination.value) !== targetDirectory) ||
        (active.requiresAck && !impactAck?.checked)) throw new Error('操作或确认状态已变化，请重新预览。');
      const request = { ...active.source, name, revision: active.revision, ...extra };
      if (active.move) request.targetDirectory = targetDirectory;
      if (active.move && !active.preview.canMove && !needsPlan(active)) throw new Error('此文档暂不支持跨目录移动。');
      let result;
      if (needsPlan(active)) {
        if (!previewAssets || !renameAssets) throw new Error('当前宿主不支持安全迁移。');
        const assetRequest = { ...request, documentKey: active.preview.key, registered: active.preview.registered, rename: true };
        if (!active.plan || active.plan.name !== name || (active.move && active.plan.targetDirectory !== request.targetDirectory)) {
          const plan = await previewAssets(assetRequest);
          if (!dialog.open || session !== active || input.value !== name ||
            (active.move && (destination.value === '.' ? '' : destination.value) !== targetDirectory)) return;
          active.plan = plan;
          error.textContent = (active.move ? '目标目录：' + (request.targetDirectory || '.') + '；' : '') + (active.plan.folder ? '新资源目录：' + active.plan.folder + '；' : '') + '图片 ' + active.plan.images + ' 张；图片引用 ' + active.plan.references + ' 处；普通链接 ' + (active.plan.linkReferences || 0) + ' 处。旧文档备份，旧图片保留；打开文档的撤销历史重新开始。其他文档链接不会自动修复。';
          submit.textContent = active.move ? '确认移动并备份' : '确认重命名并备份';
          return;
        }
        result = await renameAssets({ ...assetRequest, planId: active.plan.planId });
      } else result = await rename(request);
      // The native rename is committed; never offer retry if UI refresh fails.
      try { await onSuccess(result, active.source.root); }
      finally { dialog.close(); }
    } catch (failure) {
      resetPlan(); error.textContent = failure.message || String(failure);
    } finally {
      busy = false; cancel.disabled = false;
      enable(dialog.open && session === active);
    }
  };
  return {
    async open(source, move = false) {
      if (busy || !canStart()) throw new Error('请先完成当前文件操作或草稿恢复。');
      const active = { source: { ...source }, revision: null, move };
      session = active; error.textContent = ''; input.value = ''; enable(false);
      if (impactReport) impactReport.textContent = inspectImpact ? '正在检查工作区引用影响…' : '';
      if (impactAck) impactAck.checked = false;
      if (impactRow) impactRow.hidden = true;
      if (title) title.textContent = move ? '移动文件（同工作区、同卷）' : '重命名文件';
      if (destinationRow) destinationRow.hidden = !move;
      if (destination) { destination.value = ''; destination.required = move; }
      if (move && !destination) throw new Error('当前宿主不支持文件移动。');
      cancel.disabled = false; dialog.showModal();
      try {
        const result = await prepare(active.source);
        if (!dialog.open || session !== active) return;
        active.preview = result; active.revision = result.revision; input.value = result.name;
        resetPlan();
        if (move && !result.canMove && !needsPlan(active)) { error.textContent = '此文档可能含图片或路径依赖，当前暂不支持跨目录移动。'; return; }
        if (needsPlan(active)) error.textContent = '检测到图片资源或路径依赖，必须先预览安全迁移方案；不支持的语法将拒绝。';
        if (inspectImpact) {
          let impact;
          try { impact = await inspectImpact(active.source); }
          catch { impact = {text:'引用检查未完成，其他文档可能受影响。',requiresAck:true}; }
          if (!dialog.open || session !== active) return;
          active.impactReady = true; active.requiresAck = impact.requiresAck;
          if (impactReport) impactReport.textContent = impact.text;
          if (impactRow) impactRow.hidden = !impact.requiresAck;
        }
        active.ready = true;
        enable(true); if (move) destination.focus(); else { input.focus(); input.select(); }
      } catch (failure) {
        if (dialog.open && session === active) error.textContent = failure.message || String(failure);
      }
    },
  };
}
