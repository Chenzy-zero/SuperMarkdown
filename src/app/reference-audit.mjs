// Parse saved local Markdown with the existing engine into an inert template.
const MAX_REFS = 512;
const MAX_PATH = 2048;
export function collectWorkspaceReferences(documents, renderMarkdown, dom = document) {
  const groups = [];
  let truncated = false, parseFailures = 0, count = 0;
  const encoder = new TextEncoder();
  for (const doc of documents) {
    try {
      const template = dom.createElement('template');
      template.innerHTML = renderMarkdown(doc.content);
      const references = [], seen = new Set();
      for (const node of template.content.querySelectorAll('a[href],img[src],img[data-src]')) {
        const kind = node.tagName.toLowerCase() === 'img' ? 'image' : 'link';
        const path = kind === 'image' ? node.getAttribute('src') || node.getAttribute('data-src') : node.getAttribute('href');
        if (!path) continue;
        const key = kind + '\0' + path;
        if (seen.has(key)) continue;
        if (encoder.encode(path).length > MAX_PATH || count >= MAX_REFS) { truncated = true; continue; }
        seen.add(key); count++;
        references.push({kind,path});
      }
      // Verify revisions even for documents with no parsed references.
      groups.push({id:doc.id,revision:doc.revision,references});
    } catch { parseFailures++; groups.push({id:doc.id,revision:doc.revision,references:[]}); }
  }
  return {groups,truncated,parseFailures,count};
}
export function formatWorkspaceReferences(inventory, parsed, checked, focusId = null) {
  const labels = {exists:'目标存在',missing:'目标未找到',outside:'超出工作区（未访问）',external:'外部地址（未访问）',
    unsafe:'路径不安全或无法确认',unverified:'无法确认',unsupported:'不支持的路径（未访问）',fragment:'页内锚点（未校验）'};
  const refs = checked.references;
  const focus = focusId == null ? null : focusId.toLowerCase();
  const matches = focus == null ? refs : refs.filter(r => r.targetId?.toLowerCase() === focus);
  const lines = [
    '工作区只读引用检查（磁盘快照，不含未保存修改）',
    '已读取 Markdown：' + inventory.documents.length + '；跳过项：' + inventory.skipped + '；解析失败：' + parsed.parseFailures,
    '已检查引用：' + refs.length + '；期间变化的文档：' + checked.staleDocuments,
    '仅解析本地 Markdown 引擎识别的链接/图片，不验证锚点、不联网、不读取目标内容。',
    '未找到引用不代表无人使用；结果不可作为自动删除依据。',
  ];
  if (inventory.truncated || parsed.truncated || inventory.skipped || parsed.parseFailures || checked.staleDocuments)
    lines.push('⚠ 扫描存在上限、跳过项或文档变化，结果不完整。');
  lines.push('', focusId ? '指向 ' + focusId + ' 的已解析引用：' : '引用清单：');
  if (!matches.length) lines.push('本次未找到匹配引用（不代表没有其他引用）。');
  for (const ref of matches) {
    lines.push('[' + (ref.kind === 'image' ? '图片' : '链接') + '] ' + ref.source + ' → ' + (ref.targetId || ref.path) + ' — ' + (labels[ref.status] || '未知'));
  }
  if (focusId) {
    lines.push('', '本次工作区中未找到的目标：' + refs.filter(r=>r.status==='missing').length + '（完整清单可通过目录右键查看）');
  }
  return lines.join('\n');
}

// Advisory snapshot, never a proof of safety. The existing mutation
// revision checks are still mandatory and are independent of this report.
export function summarizeOperationImpact(inventory, parsed, checked, sourceId, dirtyCount = 0) {
  const source = sourceId.toLowerCase();
  const hits = checked.references.filter(ref => ref.targetId?.toLowerCase() === source
    && ref.source.toLowerCase() !== source);
  const uncertain = Boolean(inventory.truncated || inventory.skipped || parsed.truncated
    || parsed.parseFailures || checked.staleDocuments || checked.references.some(ref =>
      ['unsafe','unverified','unsupported','outside'].includes(ref.status)));
  const sources = [...new Set(hits.map(ref => ref.source))].sort();
  const lines = [
    '本次工作区磁盘快照：' + inventory.documents.length + ' 个 Markdown；' + sources.length + ' 个其他文档可能引用原位置。',
    ...sources.slice(0,12).map(id => '• ' + id),
  ];
  if (sources.length > 12) lines.push('另有 ' + (sources.length-12) + ' 个来源（可通过反向引用报告查看）。');
  if (uncertain) lines.push('⚠ 扫描不完整或存在未确认路径。');
  if (dirtyCount) lines.push('⚠ 当前有 ' + dirtyCount + ' 个未保存文档，未计入磁盘扫描。');
  lines.push('不会自动修复其他文档链接。未发现引用不代表安全；工作区外、备份及未识别语法不在检查范围。');
  return { text:lines.join('\n'), requiresAck: Boolean(sources.length || uncertain || dirtyCount) };
}
export function unavailableOperationImpact() {
  return {text:'⚠ 未能完成工作区引用检查。其他文档可能引用此文件，旧链接不会自动修复；确认后可继续原有安全操作。',requiresAck:true};
}
