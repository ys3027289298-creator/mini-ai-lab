
// 引用溯源：片段定位、引用编号、未引用检出
export function buildCitations(chunks, usedIds) {
  const byId = new Map(chunks.map((c) => [c.id, c]));
  return usedIds
    .filter((id) => byId.has(id))
    .map((id, i) => ({ index: i + 1, id, source: byId.get(id).source ?? null, snippet: (byId.get(id).text ?? '').slice(0, 40) }));
}

// 回答里出现 [1][2] 这类标记，要能对上引用表
export function extractMarkers(answer) {
  const out = [];
  for (const m of String(answer).matchAll(/\[(\d+)\]/g)) out.push(Number(m[1]));
  return [...new Set(out)].sort((a, b) => a - b);
}

// 引用了不存在的编号是错误，必须报出来
export function validateMarkers(answer, citations) {
  const valid = new Set(citations.map((c) => c.index));
  const used = extractMarkers(answer);
  const missing = used.filter((i) => !valid.has(i));
  const unused = citations.map((c) => c.index).filter((i) => !used.includes(i));
  return { ok: missing.length === 0, missing, unused };
}

// 溯源可点击：把 marker 换成带链接的文本
export function linkify(answer, citations) {
  const byIndex = new Map(citations.map((c) => [c.index, c]));
  return String(answer).replace(/\[(\d+)\]/g, (all, n) => {
    const c = byIndex.get(Number(n));
    if (!c) return all;
    return `[${n}](${c.source ?? '#'})`;
  });
}

// 生成后重编号：错位审计、出现/来源两种顺序、三种重复来源策略与指标排序。
// 具体实现见 ./renumber.mjs，统一从 cite 模块导出。
export * from './renumber.mjs';
