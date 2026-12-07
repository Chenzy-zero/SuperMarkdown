// Preview and confirmation are separate operations. Changing the destination
// invalidates the old plan. Never mutate the current editor document.
export function bindAssetMigration({ dialog, form, input, report, cancel, preview, copy, onSuccess }) {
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
          + '\n原文档、原资源及历史保持不变。确认后创建副本，不覆盖现有文件。';
        submit.textContent = '确认创建副本';
      } else {
        const target = await copy({ ...request, planId: plan.planId });
        dialog.close();
        // The native copy is already committed. A UI refresh failure must
        // not reopen the confirmation or imply the file was not created.
        await onSuccess(target);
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
