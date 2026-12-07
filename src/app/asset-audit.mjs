// Parse via the same local Markdown engine as export. The template stays inert,
// and the renderer never reads arbitrary paths or claims a file is an orphan.
export function collectImageReferences(markdown, renderMarkdown, dom = document) {
  const template = dom.createElement('template');
  template.innerHTML = renderMarkdown(String(markdown));
  const paths = new Set();
  let truncated = false;
  for (const img of template.content.querySelectorAll('img')) {
    const src = img.getAttribute('src') || img.getAttribute('data-src');
    if (!src) continue;
    if (paths.has(src)) continue;
    if (new TextEncoder().encode(src).length > 2048 || paths.size >= 256) { truncated = true; continue; }
    paths.add(src);
  }
  return { paths: [...paths], truncated };
}
const labels = {
  valid_header: '文件存在，格式头匹配', missing: '未找到对应文件',
  outside_scope: '不属于当前托管目录（未访问）', unknown: '非标准托管文件（未读取）',
  unsafe: '路径或文件类型不安全', unreadable: '无法读取', invalid_header: '格式头不匹配',
  not_checked: '扫描上限内未确认',
};
export function formatAssetAudit(report, referenceTruncated = false) {
  const lines = [
    '托管目录：' + report.folder + (report.folderExists ? '' : '（尚不存在）'),
    '已检查目录项：' + report.files.length + '；已解析图片引用：' + report.references.length,
    '仅当前已保存文档的解析结果和专属目录。不会联网，不修改或删除任何文件。',
    '文件存在仅表示格式头匹配，不保证图像完整；未列出的引用不代表资源未被使用。',
  ];
  if (report.truncated || referenceTruncated) lines.push('⚠ 检查达到数量或长度上限，结果不完整。');
  lines.push('', '图片引用：');
  if (!report.references.length) lines.push('未解析到图片引用。');
  for (const ref of report.references) lines.push(ref.path + ' — ' + (labels[ref.status] || '未知'));
  lines.push('', '目录清单（不是孤儿资源清单）：');
  if (!report.files.length) lines.push('无目录项。');
  for (const file of report.files) lines.push(file.name + ' — ' + (labels[file.status] || '未知'));
  return lines.join('\n');
}
