// Parse saved local Markdown with the existing engine into an inert template.
const MAX_REFS = 512;
const MAX_PATH = 2048;
export function collectWorkspaceReferences(documents, renderMarkdown, dom = document) {
  const groups = [];
  let truncated = false, parseFailures = 0, count = 0;
  const encoder = new TextEncoder();
  for (const doc of documents) {
    const source = {id:doc.id,revision:doc.revision,...(doc.backupToken ? {backupToken:doc.backupToken} : {})};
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
      groups.push({...source,references});
    } catch { parseFailures++; groups.push({...source,references:[]}); }
  }
  return {groups,truncated,parseFailures,count};
}
export function formatWorkspaceReferences(inventory, parsed, checked, focusId = null, openCount = 0) {
  const labels = {exists:'目标存在',missing:'目标未找到',outside:'超出工作区（未访问）',external:'外部地址（未访问）',
    unsafe:'路径不安全或无法确认',unverified:'无法确认',unsupported:'不支持的路径（未访问）',fragment:'页内锚点（未校验）'};
  const refs = checked.references;
  const focus = focusId == null ? null : focusId.toLowerCase();
  const matches = focus == null ? refs : refs.filter(r => r.targetId?.toLowerCase() === focus);
  const lines = [
    '工作区只读引用检查（磁盘快照，不含未保存修改）',
    '已读取 Markdown（含校验通过的恢复备份）：' + inventory.documents.length + '；跳过项：' + inventory.skipped + '；解析失败：' + parsed.parseFailures,
    '已检查引用：' + refs.length + '；期间变化的文档：' + checked.staleDocuments,
    '仅解析本地 Markdown 引擎识别的链接/图片，不验证锚点、不联网、不读取链接目标正文；只检查托管图片文件头。',
    '未找到引用不代表无人使用；结果不可作为自动删除依据。',
  ];
  if (inventory.truncated || parsed.truncated || inventory.skipped || parsed.parseFailures || checked.staleDocuments)
    lines.push('⚠ 扫描存在上限、跳过项或文档变化，结果不完整。');
  lines.push('', focusId ? '指向 ' + focusId + ' 的已解析引用：' : '引用清单：');
  if (!matches.length) lines.push('本次未找到匹配引用（不代表没有其他引用）。');
  for (const ref of matches) {
    lines.push('[' + (ref.kind === 'image' ? '图片' : '链接') + '] ' + ref.source + (ref.backupToken ? '（恢复备份 '+ref.backupToken+'）' : '') + ' → ' + (ref.targetId || ref.path) + ' — ' + (labels[ref.status] || '未知'));
  }
  if (focusId) {
    lines.push('', '本次工作区中未找到的目标：' + refs.filter(r=>r.status==='missing').length + '（完整清单可通过目录右键查看）');
  }
  if (!focusId && inventory.assets) lines.push('', ...formatAssetCandidates(inventory,parsed,checked,openCount));
  return lines.join('\n');
}

// Read-only classification. Ordinary links to images count as well.
function unresolved(ref) {
  return ['unsafe','unverified','unsupported','outside'].includes(ref.status) ||
    (ref.status === 'external' && !/^(https?:|mailto:|data:)/i.test(ref.path || ''));
}
export function classifyAssetCandidates(inventory, parsed, checked, openCount = 0) {
  const incomplete = Boolean(inventory.truncated || inventory.skipped || parsed.truncated ||
    parsed.parseFailures || checked.staleDocuments || openCount || checked.references.some(unresolved));
  const byTarget = new Map();
  for (const ref of checked.references) {
    if (!ref.targetId) continue;
    const key = ref.targetId.toLowerCase();
    if (!byTarget.has(key)) byTarget.set(key, []);
    byTarget.get(key).push(ref);
  }
  return (inventory.assets || []).map(asset => {
    const hits = byTarget.get(asset.id.toLowerCase()) || [];
    const live = new Set(hits.filter(r=>!r.backupToken && r.status==='exists').map(r=>r.source.toLowerCase()));
    const backups = new Set(hits.filter(r=>r.backupToken).map(r=>r.backupToken));
    let state;
    if (asset.inspection !== 'valid_header') state = 'unsupported';
    else if (backups.size) state = 'protected';
    else if (live.size > 1) state = 'shared';
    else if (live.size) state = 'referenced';
    else if (incomplete || hits.length) state = 'uncertain';
    else state = 'candidate';
    return {id:asset.id,state,liveSources:live.size,backupSources:backups.size};
  });
}
function formatAssetCandidates(inventory,parsed,checked,openCount) {
  const rows = classifyAssetCandidates(inventory,parsed,checked,openCount);
  const lines = ['托管图片只读候选（不执行清理）',
    '恢复备份按原文档位置解析。未保存内容、撤销历史、其他类型文档、工作区外及未知语法不在完整保护范围。',
    '候选仅代表本次未发现引用，不是孤儿证明；扫描不完整或有打开文档时未匹配项标为 uncertain。'];
  for (const state of ['referenced','shared','protected','candidate','uncertain','unsupported']) {
    lines.push(state+'：'+rows.filter(r=>r.state===state).length);
  }
  for (const row of rows) lines.push('['+row.state+'] '+row.id+'（已保存来源 '+row.liveSources+'，恢复备份 '+row.backupSources+'）');
  return lines;
}

// Advisory snapshot, never a proof of safety. The existing mutation
// revision checks are still mandatory and are independent of this report.
export function summarizeOperationImpact(inventory, parsed, checked, sourceId, dirtyCount = 0) {
  const source = sourceId.toLowerCase();
  const hits = checked.references.filter(ref => ref.targetId?.toLowerCase() === source
    && (ref.backupToken || ref.source.toLowerCase() !== source));
  const uncertain = Boolean(inventory.truncated || inventory.skipped || parsed.truncated
    || parsed.parseFailures || checked.staleDocuments || checked.references.some(unresolved));
  const sources = [...new Set(hits.map(ref => ref.source + (ref.backupToken ? '（恢复备份 '+ref.backupToken+'）' : '')))].sort();
  const lines = [
    '本次工作区磁盘快照：' + inventory.documents.length + ' 个 Markdown；' + sources.length + ' 个其他文档可能引用原位置。',
    ...sources.slice(0,12).map(id => '• ' + id),
  ];
  if (sources.length > 12) lines.push('另有 ' + (sources.length-12) + ' 个来源（可通过反向引用报告查看）。');
  if (uncertain) lines.push('⚠ 扫描不完整或存在未确认路径。');
  if (dirtyCount) lines.push('⚠ 当前有 ' + dirtyCount + ' 个未保存文档，未计入磁盘扫描。');
  lines.push('不会自动修复其他文档链接。未发现引用不代表安全；已校验的恢复备份纳入检查；工作区外、历史无校验备份及未识别语法不在完整检查范围。');
  return { text:lines.join('\n'), requiresAck: Boolean(sources.length || uncertain || dirtyCount) };
}
export function unavailableOperationImpact() {
  return {text:'⚠ 未能完成工作区引用检查。其他文档可能引用此文件，旧链接不会自动修复；确认后可继续原有安全操作。',requiresAck:true};
}
