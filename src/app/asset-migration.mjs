// Preview and confirmation are separate operations. Changing the destination
// invalidates the old plan. Rename is distinct from copying and explicit.
export function bindAssetMigration({ dialog, form, input, report, cancel, preview, copy, rename = copy, beforeConfirm = async () => {}, onSuccess }) {
  const submit = form.querySelector('[type="submit"]');
  let source = null, plan = null, busy = false;
  function resetPlan() { plan = null; submit.textContent = '预览迁移'; }
  input.oninput = () => { resetPlan(); report.textContent = ''; };
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  cancel.onclick = () => { if (!busy) dialog.close(); };
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || !dialog.open || !source) return;
    const request = { ...source, name: input.value };
    busy = true; input.disabled = submit.disabled = cancel.disabled = true;
    try {
      if (!plan || plan.name !== request.name) {
        plan = await preview(request);
        report.textContent = '新文档：' + plan.name + '\n新资源目录：' + plan.folder
          + '\n图片：' + plan.images + ' 张；引用：' + plan.references + ' 处；资源大小：' + plan.bytes + ' 字节'
          + (request.rename
            ? '\n旧文档转入备份目录，旧图片保留。当前标签页切换到新文档；撤销/重做历史将重新开始。其他文档的旧链接不会自动修复。'
            : '\n原文档、原资源及历史保持不变。确认后创建副本，不覆盖现有文件。');
        submit.textContent = request.rename ? '确认重命名并备份原文' : '确认创建副本';
      } else {
        await beforeConfirm(request);
        const target = await (request.rename ? rename : copy)({ ...request, planId: plan.planId });
        // Apply the new identity before releasing the modal and queued opens.
        try { await onSuccess(target); } finally { dialog.close(); }
      }
    } catch (error) { resetPlan(); report.textContent = error.message || String(error); }
    finally { busy = false; input.disabled = submit.disabled = cancel.disabled = false; }
  };
  return {
    open(snapshot, suggestedName) {
      if (busy || dialog.open) return;
      source = { ...snapshot }; resetPlan(); report.textContent = '';
      input.value = suggestedName; dialog.showModal(); input.focus(); input.select();
    },
  };
}
