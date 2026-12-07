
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

// ---------- 轮次引用：引用编号 [n] 直接对应第 n 轮，用户可按轮核对 ----------
// 轮次号优先取 turn.round；没有显式编号时按数组位置 +1（与前端维护的轮序一致）
export function roundNumberOf(turn, index) {
  const r = Number(turn?.round ?? turn?.no);
  return Number.isInteger(r) && r > 0 ? r : index + 1;
}

// 由完整历史生成轮次引用表；incomplete 轮不进表——打断的半句话不允许被引用为事实
export function buildRoundTable(turns, { excludeIncomplete = true } = {}) {
  const list = Array.isArray(turns) ? turns : [];
  const table = [];
  list.forEach((turn, i) => {
    if (excludeIncomplete && (turn?.interrupted === true || turn?.complete === false ||
      turn?.status === 'incomplete' || turn?.status === 'interrupted')) return;
    const round = roundNumberOf(turn, i);
    table.push({
      round,
      label: `[${round}]`,
      role: turn?.role ?? 'unknown',
      id: turn?.id ?? null,
      snippet: String(turn?.text ?? '').replace(/\s+/g, ' ').slice(0, 40),
    });
  });
  return table;
}

// 证据词：数字、拉丁词、中文二元组（确定性，无外部模型）
function salientTerms(text) {
  const s = String(text ?? '');
  const terms = new Set();
  for (const m of s.match(/\d+(?:\.\d+)?/g) ?? []) terms.add(m);
  for (const m of s.match(/[A-Za-z]{2,}/g) ?? []) terms.add(m.toLowerCase());
  const runs = s.match(/[一-龥]+/g) ?? [];
  for (const run of runs) {
    const ch = [...run];
    for (let i = 0; i + 1 < ch.length; i++) terms.add(ch[i] + ch[i + 1]);
  }
  return [...terms];
}

// 支持度：回答里是否出现被引轮次的关键证据词；完全不重叠说明引用对不上
export function supportOverlap(answer, turnText) {
  const terms = salientTerms(turnText);
  if (!terms.length) return { supported: true, score: 1, hits: 0, total: 0 };
  const a = String(answer ?? '');
  let hits = 0;
  for (const t of terms) if (a.includes(t)) hits++;
  const score = hits / terms.length;
  return { supported: hits >= 1 && score >= 0.12, score: Math.round(score * 1000) / 1000, hits, total: terms.length };
}

// 核对回答中的 [n]：编号必须存在于轮次表，且被引轮次要能支撑回答内容
export function verifyRoundAnswer(answer, table, turns) {
  const byRound = new Map((table ?? []).map((c) => [c.round, c]));
  const turnByRound = new Map();
  (Array.isArray(turns) ? turns : []).forEach((t, i) => turnByRound.set(roundNumberOf(t, i), t));
  const markers = extractMarkers(answer);
  const missing = markers.filter((n) => !byRound.has(n));
  const unsupported = [];
  const support = {};
  for (const n of markers) {
    const row = byRound.get(n);
    const turn = turnByRound.get(n);
    if (!row || !turn) continue;
    const r = supportOverlap(answer, turn?.text ?? row.snippet ?? '');
    support[n] = r;
    if (!r.supported) unsupported.push(n);
  }
  return { ok: missing.length === 0 && unsupported.length === 0, markers, missing, unsupported, support };
}

// 渲染引用对照说明，随上下文给模型 / 给前端核对
export function renderCitationGuide(table) {
  return (table ?? []).map((c) => `[${c.round}] 第${c.round}轮·${c.role === 'user' ? '用户' : c.role === 'assistant' ? '助手' : c.role}：${c.snippet}`).join('\n');
}
