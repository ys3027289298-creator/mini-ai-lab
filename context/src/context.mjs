
//
// 对话上下文编排：把「按轮数截断、超过十轮丢最早」换成
// 「按与当前问题的相关性排序取前若干 + 被丢轮次走字段摘要 + 轮次引用 + 打断标记 + 长期记忆」。
//
// 对应事故：对话到第 30 轮，第 1 轮说过「青霉素过敏，阿莫西林也起过皮疹」；
// 旧策略只留最近 10 轮，第 11 轮起第 1 轮就被丢掉，第 30 轮问阿莫西林能不能吃时模型一无所知。
//
// 确定性约定：全程纯函数、无随机、无墙钟参与排序；同分按原始轮次升序；
// 同一段对话重放两次，选出的轮次、渲染上下文、指纹必须一致。
//

import { createHash } from 'node:crypto';
import { buildFieldSummary, fieldMatches } from '../../fields/src/fields.mjs';
import { buildRoundTable } from '../../cite/src/cite.mjs';

// ---------- token 估算：与 tokenize 模块同口径（中文约 1 token/字，其他非空白约 0.25） ----------
export function estimateTokens(text) {
  const s = String(text ?? '');
  let tokens = 0;
  for (const ch of s) {
    if (/[一-龥]/.test(ch)) tokens += 1;
    else if (/\s/.test(ch)) tokens += 0;
    else tokens += 0.25;
  }
  return Math.ceil(tokens);
}

// ---------- 确定性分词：中文单字 + 相邻二元组，拉丁/数字整词 ----------
export function termsOf(text) {
  const s = String(text ?? '');
  const terms = [];
  for (const run of s.match(/[一-龥]+/g) ?? []) {
    const chars = [...run];
    for (const ch of chars) terms.push(`c:${ch}`);
    for (let i = 0; i + 1 < chars.length; i++) terms.push(`b:${chars[i]}${chars[i + 1]}`);
  }
  for (const m of s.match(/[A-Za-z]+\d*|\d+(?:\.\d+)?/g) ?? []) terms.push(`w:${m.toLowerCase()}`);
  return terms;
}

export function termVector(text) {
  const vec = new Map();
  for (const t of termsOf(text)) vec.set(t, (vec.get(t) ?? 0) + 1);
  return vec;
}

// 打分用内容向量：中文二元组 + 拉丁/数字词。去掉单字项——
// 「我/的/了」这类高频单字会让不相干的短文本也有不低的余弦，稀释真正的词面信号。
export function contentVector(text) {
  const vec = new Map();
  for (const t of termsOf(text)) {
    if (t.startsWith('c:')) continue;
    vec.set(t, (vec.get(t) ?? 0) + 1);
  }
  return vec;
}

export function cosineMaps(a, b) {
  if (!a.size || !b.size) return 0;
  let dot = 0;
  for (const [t, wa] of a) {
    const wb = b.get(t);
    if (wb) dot += wa * wb;
  }
  let na = 0, nb = 0;
  for (const w of a.values()) na += w * w;
  for (const w of b.values()) nb += w * w;
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

// 医学药品类别桥接：「阿莫西林」与「青霉素」字面不重合，但同属青霉素类，
// 过敏史轮次与用药问题轮次应因此被判定相关。这是业务相似度，不是随机兜底。
const PENICILLIN_WORDS = ['青霉素', '阿莫西林', '氨苄西林', '青霉素V钾'];
const CEPHALO_WORDS = ['头孢'];
const DRUG_HINT_RE = /(阿莫西林|青霉素|氨苄西林|头孢|布洛芬|对乙酰氨基酚|甲硝唑|左氧氟沙星|阿奇霉素|阿司匹林|止咳糖浆|胶囊|药片|消炎药|抗生素)/;

function drugClasses(text) {
  const cls = new Set();
  const s = String(text ?? '');
  if (PENICILLIN_WORDS.some((w) => s.includes(w))) cls.add('penicillin');
  if (CEPHALO_WORDS.some((w) => s.includes(w))) cls.add('cephalosporin');
  return cls;
}

function medicalBridge(turnText, query) {
  const qc = drugClasses(query);
  const dc = drugClasses(turnText);
  let bonus = 0;
  if ([...qc].some((c) => dc.has(c))) bonus += 0.3;
  // 轮次含过敏/皮疹事实，当前问题又在问药 → 安全相关，必须排到前面
  if (/(过敏|皮疹)/.test(turnText) && DRUG_HINT_RE.test(query)) bonus += 0.15;
  return Math.min(0.4, bonus);
}

// 相关性分 [0,1]：余弦 + 查询二元组覆盖 + 词覆盖，医疗场景加类别桥接
export function relevanceScore(turnText, query, { scenario } = {}) {
  const q = String(query ?? '').trim();
  const d = String(turnText ?? '');
  if (!q) return 0.5;
  const vq = contentVector(q);
  const vd = contentVector(d);
  const cos = cosineMaps(vq, vd);
  const qBigrams = [...new Set(termsOf(q).filter((t) => t.startsWith('b:')))];
  let biHits = 0;
  for (const b of qBigrams) if (vd.has(b)) biHits += 1;
  const bigramCover = qBigrams.length ? biHits / qBigrams.length : 0;
  const qWords = [...new Set(termsOf(q).filter((t) => t.startsWith('w:')))];
  let wordHits = 0;
  for (const w of qWords) if (vd.has(w)) wordHits += 1;
  const wordCover = qWords.length ? wordHits / qWords.length : 0;
  let score = 0.45 * cos + 0.4 * bigramCover + 0.15 * wordCover;
  if (scenario === 'medical') score += medicalBridge(d, q);
  return Math.max(0, Math.min(1, score));
}

// ---------- 轮次状态 ----------
export function roundOfTurn(turn, index) {
  const r = Number(turn?.round ?? turn?.no);
  return Number.isInteger(r) && r > 0 ? r : index + 1;
}

export function isIncompleteTurn(turn) {
  return turn?.interrupted === true || turn?.complete === false ||
    turn?.status === 'incomplete' || turn?.status === 'interrupted';
}

// 用户中途取消请求时，已生成的部分不能被当成完整一轮落库。
// 这是存储层标记：返回的记录带 interrupted/complete:false，后续组装会把它排除出语义关联并把标记送给模型。
export function markTurnInterrupted(turn, { at = null, partial = '' } = {}) {
  return {
    ...turn,
    text: partial || turn?.text || '',
    partial: partial || turn?.text || '',
    interrupted: true,
    complete: false,
    status: 'interrupted',
    interruptedAt: at,
  };
}

export function roleLabel(role) {
  if (role === 'user') return '用户';
  if (role === 'assistant') return '助手';
  if (role === 'system') return '系统';
  return role ?? 'unknown';
}

function chatRole(role) {
  if (role === 'user' || role === 'assistant' || role === 'system') return role;
  return 'user';
}

// ---------- 旧策略（对照基线）：按时间取最近 maxTurns 轮，最早的直接丢 ----------
export function trimByRecency(turns, maxTurns = 10) {
  const list = Array.isArray(turns) ? turns : [];
  const kept = list.length > maxTurns ? list.slice(list.length - maxTurns) : [...list];
  const keptRounds = kept.map((t, i) => roundOfTurn(t, list.length - maxTurns + i));
  const droppedRounds = list.slice(0, Math.max(0, list.length - maxTurns)).map((t, i) => roundOfTurn(t, i));
  return { turns: kept, keptRounds, droppedRounds, trimmed: droppedRounds.length };
}

// ---------- 相关性排序：不完整轮不参与语义关联 ----------
export function rankTurns(turns, query, { scenario } = {}) {
  const list = Array.isArray(turns) ? turns : [];
  const ranked = [];
  const incompleteRounds = [];
  list.forEach((t, i) => {
    const round = roundOfTurn(t, i);
    if (isIncompleteTurn(t)) { incompleteRounds.push(round); return; }
    ranked.push({ round, index: i, turn: t, score: relevanceScore(t.text, query, { scenario }) });
  });
  // 分数降序；同分按轮次升序 —— 确定性 tie-break，重放一致
  ranked.sort((a, b) => (b.score - a.score) || (a.round - b.round));
  return { ranked, incompleteRounds };
}

// 核心式子：进入上下文的轮次 = 相关性排序后取前 topK（不是时间最近的 topK）
export function selectByRelevance(turns, query, { topK = 6, minScore = 0, fallback = 'recent', scenario } = {}) {
  const { ranked, incompleteRounds } = rankTurns(turns, query, { scenario });
  let pickedItems = ranked.filter((r) => r.score >= minScore).slice(0, topK);
  let fallbackUsed = false;
  if (pickedItems.length === 0 && fallback === 'recent' && ranked.length) {
    // 词面与业务信号都为 0（全新话题）时相似度无法区分，退回最近若干轮作为确定性先验
    pickedItems = [...ranked].sort((a, b) => b.round - a.round).slice(0, topK);
    fallbackUsed = true;
  }
  // 恢复原始轮次顺序用于渲染；轮次号直接用排序时算出的稳定 round
  const picked = pickedItems.map((r) => ({ turn: r.turn, round: r.round })).sort((a, b) => a.round - b.round);
  return {
    selectedTurns: picked.map((p) => p.turn),
    selectedRounds: picked.map((p) => p.round),
    ranked: ranked.map((r) => ({ round: r.round, score: Math.round(r.score * 1000) / 1000 })),
    incompleteRounds,
    fallbackUsed,
  };
}

// ---------- 模型可见上下文渲染：引用编号 [n] 与第 n 轮对应；打断标记显式给出 ----------
export function renderContextText({ query, selectedTurns = [], summary = null, notices = [], longTermFacts = [] }) {
  const lines = [];
  if (longTermFacts.length) {
    lines.push('【长期记忆·跨会话保留的稳定信息】');
    for (const f of longTermFacts) lines.push(`- ${f.text}${f.source ? `（来源：${f.source}）` : ''}`);
    lines.push('');
  }
  if (summary?.text) {
    lines.push(summary.text);
    lines.push('');
  }
  for (const n of notices) lines.push(`【打断标记·系统】${n}`);
  if (notices.length) lines.push('');
  lines.push('【对话原文】每行开头的 [n] 是引用编号，n 与原始轮次一一对应；回答用到某轮信息时，必须在句末标注 [n] 以便核对。');
  for (const t of selectedTurns) {
    const round = roundOfTurn(t);
    lines.push(`[${round}] ${roleLabel(t.role)}：${String(t.text ?? '')}`);
  }
  lines.push('');
  lines.push(`【当前问题】${String(query ?? '')}`);
  return lines.join('\n');
}

// ---------- 端到端组装 ----------
export function assembleContext(input = {}) {
  const {
    sessionId = 'default',
    turns = [],
    query = '',
    scenario = 'medical',
    topK = 6,
    minScore = 0,
    fallback = 'recent',
    summaryCache = null,
    longTermFacts = [],
    includeSummary = true,
  } = input;

  const list = Array.isArray(turns) ? turns : [];
  const normTurns = list.map((t, i) => ({ ...t, round: roundOfTurn(t, i) }));
  const turnByRound = new Map(normTurns.map((t) => [t.round, t]));

  const incompleteRounds = [];
  const completeTurns = [];
  for (const t of normTurns) {
    if (isIncompleteTurn(t)) incompleteRounds.push(t.round);
    else completeTurns.push(t);
  }
  const { ranked } = rankTurns(normTurns, query, { scenario });
  const picked = ranked.filter((r) => r.score >= minScore).slice(0, topK);
  let fallbackUsed = false;
  let pickedItems = picked;
  if (picked.length === 0 && fallback === 'recent' && ranked.length) {
    pickedItems = [...ranked].sort((a, b) => b.round - a.round).slice(0, topK);
    fallbackUsed = true;
  }
  const selectedTurns = pickedItems
    .map((r) => r.turn)
    .sort((a, b) => a.round - b.round);
  const selectedRounds = selectedTurns.map((t) => t.round);
  const selectedSet = new Set(selectedRounds);
  const droppedTurns = completeTurns.filter((t) => !selectedSet.has(t.round)).sort((a, b) => a.round - b.round);
  const droppedRounds = droppedTurns.map((t) => t.round);

  // 被丢轮次 → 场景字段摘要；摘要走会话缓存（键=会话编号，TTL 跟会话）
  let summary = null;
  let summaryFromCache = false;
  if (includeSummary && droppedTurns.length) {
    const coversUpTo = droppedTurns[droppedTurns.length - 1].round;
    if (summaryCache && typeof summaryCache.get === 'function') {
      const hit = summaryCache.get(sessionId);
      if (hit.hit && hit.value && hit.value.scenario === scenario && (hit.entry?.coversUpTo ?? -1) >= coversUpTo) {
        summary = hit.value;
        summaryFromCache = true;
      }
    }
    if (!summary) {
      summary = buildFieldSummary(droppedTurns, scenario);
      summary.coversUpTo = coversUpTo;
      if (summaryCache && typeof summaryCache.set === 'function') {
        summaryCache.set(sessionId, summary, { coversUpTo });
      }
    }
  }

  // 打断标记：库里标记之外，必须把标记送进模型载荷（notice + system message）
  const notices = incompleteRounds.map((r) => {
    const t = turnByRound.get(r);
    return `第${r}轮${roleLabel(t?.role)}的回复被用户中途打断，生成内容不完整（incomplete）。该轮已排除出语义关联，不得把其中的半截话当作事实、数字或承诺引用。`;
  });

  const citations = buildRoundTable(normTurns);

  const contextText = renderContextText({ query, selectedTurns, summary, notices, longTermFacts });

  // 对话接口的 messages 形态：打断标记与摘要都以 system 消息给到模型；轮次带 [n] 编号
  const messages = [];
  if (longTermFacts.length) {
    messages.push({ role: 'system', content: `【长期记忆·跨会话稳定信息】\n${longTermFacts.map((f) => `- ${f.text}`).join('\n')}` });
  }
  if (summary?.text) messages.push({ role: 'system', content: summary.text });
  for (const n of notices) messages.push({ role: 'system', content: `【打断标记】${n}` });
  for (const t of selectedTurns) messages.push({ role: chatRole(t.role), content: `[${t.round}] ${String(t.text ?? '')}` });
  messages.push({ role: 'user', content: String(query ?? '') });

  return {
    sessionId,
    scenario,
    query: String(query ?? ''),
    selectedTurns,
    selectedRounds,
    droppedRounds,
    incompleteRounds,
    ranked: ranked.map((r) => ({ round: r.round, score: Math.round(r.score * 1000) / 1000 })),
    fallbackUsed,
    summary,
    summaryFromCache,
    notices,
    citations,
    longTermFacts,
    messages,
    contextText,
    stats: {
      turns: normTurns.length,
      complete: completeTurns.length,
      selected: selectedTurns.length,
      dropped: droppedTurns.length,
      incomplete: incompleteRounds.length,
      contextTokens: estimateTokens(contextText),
      rawTokens: selectedTurns.reduce((a, t) => a + estimateTokens(t.text), 0),
      summaryTokens: summary ? estimateTokens(summary.text) : 0,
      similarityCalls: completeTurns.length,
    },
  };
}

// ---------- 重放指纹：只对模型可见内容与选择结果取哈希，保证重放可核对 ----------
export function stableStringify(value) {
  return JSON.stringify(value, (_key, v) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      return Object.keys(v).sort().reduce((o, k) => { o[k] = v[k]; return o; }, {});
    }
    return v;
  });
}

export function contextFingerprint(bundle) {
  const part = {
    contextText: bundle.contextText,
    selectedRounds: bundle.selectedRounds,
    incompleteRounds: bundle.incompleteRounds,
    summaryText: bundle.summary?.text ?? null,
    citationRounds: (bundle.citations ?? []).map((c) => c.round),
  };
  return createHash('sha256').update(stableStringify(part)).digest('hex');
}

// ---------- 成本 × 信息完整度：两条路线各算一次，照两个指标挑 ----------
function evidencePresent(req, ctx) {
  if (Array.isArray(req.terms)) {
    return req.terms.every((t) => ctx.contextText.includes(String(t)));
  }
  if (req.round != null) {
    if (ctx.selectedRounds.includes(req.round)) return true;
    if (ctx.summaryRefs?.has(req.round)) return true;
    return false;
  }
  if (req.field && req.value != null) {
    if (ctx.contextText.includes(String(req.value))) return true;
    return (ctx.summaryItems ?? []).some((it) => fieldMatches(it, { field: req.field, value: req.value }));
  }
  return true;
}

// policy: 'relevance'（相关性裁剪）| 'summary'（摘要压缩）| 'max_window'（全量硬塞反例）
export function evaluatePolicy(policy, input = {}) {
  const { turns = [], query = '', scenario = 'medical', topK = 6, keepRecent = 3, required = [] } = input;
  const normTurns = (Array.isArray(turns) ? turns : []).map((t, i) => ({ ...t, round: roundOfTurn(t, i) }));
  const completeTurns = normTurns.filter((t) => !isIncompleteTurn(t));

  let contextText = '';
  let selectedRounds = [];
  const summaryRefs = new Set();
  let summaryItems = [];
  let mode = '';
  let similarityCalls = 0;

  if (policy === 'relevance') {
    const b = assembleContext({ turns: normTurns, query, scenario, topK, includeSummary: false });
    contextText = b.contextText;
    selectedRounds = b.selectedRounds;
    similarityCalls = b.stats.similarityCalls;
    mode = `相关性裁剪：相似度排序取前 ${topK} 轮原文，其余不进上下文（精确，但每轮都要算相似度）`;
  } else if (policy === 'summary') {
    const recent = completeTurns.slice(-keepRecent);
    const older = completeTurns.slice(0, Math.max(0, completeTurns.length - keepRecent));
    const summary = buildFieldSummary(older, scenario);
    summaryItems = summary.items;
    for (const r of summary.refs) summaryRefs.add(r);
    const lines = [];
    if (summary.text) lines.push(summary.text);
    for (const t of recent) lines.push(`[${t.round}] ${roleLabel(t.role)}：${String(t.text ?? '')}`);
    lines.push('', `【当前问题】${query}`);
    contextText = lines.join('\n');
    selectedRounds = recent.map((t) => t.round);
    mode = `摘要压缩：最近 ${keepRecent} 轮原文 + 其余 ${older.length} 轮的场景字段摘要（省 token，但抽取不到的细节会丢）`;
  } else if (policy === 'max_window') {
    const lines = completeTurns.map((t) => `[${t.round}] ${roleLabel(t.role)}：${String(t.text ?? '')}`);
    lines.push('', `【当前问题】${query}`);
    contextText = lines.join('\n');
    selectedRounds = completeTurns.map((t) => t.round);
    mode = `最大窗口：${completeTurns.length} 轮原文全部硬塞（连贯但贵，窗口再大也有上限）`;
  } else {
    throw new Error(`unknown policy: ${policy}`);
  }

  const checks = required.map((req) => ({ req, ok: evidencePresent(req, { contextText, selectedRounds, summaryRefs, summaryItems }) }));
  const satisfied = checks.filter((c) => c.ok).length;
  const completeness = required.length ? satisfied / required.length : 1;
  return {
    policy, mode,
    tokens: estimateTokens(contextText),
    completeness: Math.round(completeness * 1000) / 1000,
    satisfied, required: required.length,
    similarityCalls,
    missing: checks.filter((c) => !c.ok).map((c) => c.req),
    contextText,
  };
}

export function comparePolicies(input = {}, { policies = ['relevance', 'summary'] } = {}) {
  const evaluations = policies.map((p) => evaluatePolicy(p, input));
  return { evaluations, choice: choosePolicy(evaluations, input.choice ?? {}) };
}

// 选择规则：先满足信息完整度门槛（默认 0.8，对应误差≤两成），再在达标方案里选成本最低；
// 都不达标时选完整度最高的。排序键全确定性，重放结果一致。
export function choosePolicy(evaluations, { completenessFloor = 0.8 } = {}) {
  const evals = Array.isArray(evaluations) ? evaluations : [];
  if (!evals.length) return { choice: null, reason: '没有可比较的方案' };
  const feasibility = evals.map((e) => ({ policy: e.policy, feasible: e.completeness + 1e-9 >= completenessFloor }));
  const feasible = evals.filter((e) => e.completeness + 1e-9 >= completenessFloor);
  const policyOrder = { relevance: 0, summary: 1, max_window: 2 };
  const byCost = (a, b) => (a.tokens - b.tokens) || (b.completeness - a.completeness) ||
    ((policyOrder[a.policy] ?? 9) - (policyOrder[b.policy] ?? 9));
  const byCompleteness = (a, b) => (b.completeness - a.completeness) || (a.tokens - b.tokens) ||
    ((policyOrder[a.policy] ?? 9) - (policyOrder[b.policy] ?? 9));
  // 有达标方案：先过完整度门槛，再选成本最低；全部不达标：先选完整度最高的，再比成本
  const sorted = feasible.length ? [...feasible].sort(byCost) : [...evals].sort(byCompleteness);
  const choice = sorted[0];
  const reason = feasible.length
    ? `完整度门槛 ${completenessFloor} 下 ${feasible.length} 个方案达标，选 token 成本最低的 ${choice.policy}（${choice.tokens} tokens，完整度 ${choice.completeness}）`
    : `无方案达到完整度门槛 ${completenessFloor}，退选完整度最高的 ${choice.policy}（${choice.completeness}），需补字段/记忆`;
  return { choice: choice.policy, reason, feasibility, evaluations: evals.map((e) => ({ policy: e.policy, tokens: e.tokens, completeness: e.completeness })) };
}

// ---------- 三条验收线的误差度量（标注语料驱动） ----------
export function setRoundError(predRounds, goldRounds) {
  const P = new Set(predRounds);
  const G = new Set(goldRounds);
  let tp = 0;
  for (const r of P) if (G.has(r)) tp += 1;
  const fp = P.size - tp;
  const fn = G.size - tp;
  const denom = P.size + G.size;
  return { tp, fp, fn, predSize: P.size, goldSize: G.size, errorRate: denom ? (fp + fn) / denom : 0 };
}

// 验收线 1：裁剪依据——预测保留轮次与标注必留轮次的集合误差（1 - Dice 口径）
export function pruningReport(cases) {
  const rows = (cases ?? []).map((c) => {
    const r = selectByRelevance(c.turns, c.query, { topK: c.topK ?? 6, scenario: c.scenario, ...(c.opts ?? {}) });
    const m = setRoundError(r.selectedRounds, c.goldKeep ?? []);
    return { name: c.name, pred: r.selectedRounds, gold: c.goldKeep ?? [], fallbackUsed: r.fallbackUsed, ...m };
  });
  const FP = rows.reduce((a, r) => a + r.fp, 0);
  const FN = rows.reduce((a, r) => a + r.fn, 0);
  const denom = rows.reduce((a, r) => a + r.predSize + r.goldSize, 0);
  return { rows, tp: rows.reduce((a, r) => a + r.tp, 0), fp: FP, fn: FN, errorRate: denom ? (FP + FN) / denom : 0 };
}

// 验收线 3：打断标记——每个标注打断事件要做到 标记/排除/送达 三项；完整轮不得误标；漏句不得泄漏
export function interruptReport(cases) {
  const rows = [];
  let totalChecks = 0;
  let failures = 0;
  for (const c of cases ?? []) {
    const b = assembleContext({ turns: c.turns, query: c.query ?? '继续', scenario: c.scenario ?? 'medical', topK: c.topK ?? 6, includeSummary: c.includeSummary ?? false });
    const gold = c.goldIncomplete ?? [];
    const setErr = setRoundError(b.incompleteRounds, gold);
    const events = gold.map((round) => {
      const marked = b.incompleteRounds.includes(round);
      const excluded = !b.ranked.some((x) => x.round === round) && !b.selectedRounds.includes(round);
      const noticed = b.notices.some((n) => n.includes(`第${round}轮`)) && b.contextText.includes(`第${round}轮`);
      const leakPhrase = c.leakPhrases?.[round];
      const noLeak = leakPhrase ? !b.contextText.includes(leakPhrase) : true;
      const checks = { marked, excluded, noticed, noLeak };
      const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
      totalChecks += 4; // 每个打断事件四项检查（无泄漏短语时 noLeak 恒真，仍计一项）
      failures += failed.length;
      return { round, checks, failed, ok: failed.length === 0 };
    });
    // 完整轮误标检查：每个非标注轮都不应出现在 incompleteRounds
    const allRounds = c.turns.map((t, i) => roundOfTurn(t, i));
    const falseMarks = b.incompleteRounds.filter((r) => !gold.includes(r));
    totalChecks += allRounds.length;
    failures += falseMarks.length;
    rows.push({ name: c.name, predIncomplete: b.incompleteRounds, gold, setError: setErr.errorRate, events, falseMarks });
  }
  return { rows, totalChecks, failures, errorRate: totalChecks ? failures / totalChecks : 0 };
}
