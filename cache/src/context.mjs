
// 多轮上下文入键：缓存键不能只有当前问句。
// 做法：取最近 lastTurns 轮「用户问句」做规范化摘要；用最近提及实体做指代消解
// （「那它呢」的「它」→ 上一轮最后提到的商品/订单）；产出：
//   - summary   人类可读的规范上下文摘要（键的语义内容，含最近几轮原文与指代映射）
//   - ctxFp     摘要的确定性指纹，进结构化缓存键
//   - augmentText 供向量器编码的增广文本：当前句意图主导，上下文只补「缺失的槽位」
//                 （指代实体标签；当前句抽不出意图时才补紧邻上一轮话题）
// 全部为纯函数：同一历史+当前句任意次得到同一结果（重放确定性的基础）。
import { fnv1a, normalizeText } from './vectorize.mjs';
import { extractSlots, ENTITY_LABELS } from './slots.mjs';

export const DEFAULT_LAST_TURNS = 3;

// 中文指代/省略触发词（长词优先）。用无 g 的源串，每次匹配新建正则，
// 避免共享带 /g 正则的 lastIndex 状态在 test/matchAll 之间互相污染。
const PRONOUN_PATTERN = '那它呢|那它|它们|他们|她们|它|他|她|这个|那个|这款|那款|这台|那台|这家|那家|这些|那些|这|那';
const PRONOUN_TEST_RE = new RegExp(PRONOUN_PATTERN);
const PRONOUN_MATCH_RE = new RegExp(PRONOUN_PATTERN, 'g');

export function hasPronoun(text) {
  return PRONOUN_TEST_RE.test(String(text ?? ''));
}

// 从一组历史问句中找「最近显著实体」：从最近一轮往前，取该轮最后一个被提及的实体
export function lastSalientEntity(historyTexts) {
  for (let i = historyTexts.length - 1; i >= 0; i--) {
    const ents = extractSlots(historyTexts[i]).entities;
    if (ents.length) return ents[ents.length - 1];
  }
  return null;
}

// 解析当前句中的指代词：当前句自带实体时以当前句为准（新话题），否则回指最近显著实体
export function resolveContext(historyTexts, currentText, { lastTurns = DEFAULT_LAST_TURNS } = {}) {
  const history = (historyTexts ?? []).map((t) => normalizeText(t)).filter(Boolean);
  const recentTurns = history.slice(-lastTurns);
  const current = normalizeText(currentText);

  const currentSlots = extractSlots(current);
  const currentEntities = currentSlots.entities;
  const salient = currentEntities.length ? currentEntities[currentEntities.length - 1] : lastSalientEntity(recentTurns);

  const resolutions = [];
  if (hasPronoun(current) && salient) {
    const pronouns = [...current.matchAll(PRONOUN_MATCH_RE)].map((m) => m[0]);
    for (const p of new Set(pronouns)) {
      resolutions.push({ pronoun: p, to: salient.canonical, label: salient.label ?? ENTITY_LABELS[salient.canonical] ?? salient.canonical });
    }
  }

  // 上下文里出现过的实体链（去重保序），用于键与审计
  const chain = [];
  for (const t of recentTurns) {
    for (const e of extractSlots(t).entities) {
      if (!chain.includes(e.canonical)) chain.push(e.canonical);
    }
  }
  for (const e of currentEntities) if (!chain.includes(e.canonical)) chain.push(e.canonical);
  if (resolutions.length && salient && !chain.includes(salient.canonical)) chain.push(salient.canonical);

  // 规范摘要：轮次原文（规范化后）+ 指代映射。键只依赖这份规范串，不依赖原始标点/空白。
  const refPart = resolutions.map((r) => `${r.pronoun}->${r.to}`).sort().join(',');
  const summary = `turns=[${recentTurns.join(' | ')}] current=${current} refs=[${refPart}]`;
  const ctxFp = fnv1a(`cache-ctx-v1|${summary}`).toString(16).padStart(8, '0');

  // 增广向量文本：当前句意图为主；上下文只补缺失槽位——
  // 1) 指代词解析出的实体标签（让「那它有货吗」带上 iPhone 15 / MacBook Air）；
  // 2) 当前句抽不出明确意图（如「重置后验证码多久有效」）时，补紧邻上一轮原文作话题锚。
  const augmentParts = [current];
  const labelPart = resolutions.map((r) => r.label).filter(Boolean);
  if (labelPart.length) augmentParts.push(...labelPart);
  if (currentSlots.intent === 'other' && recentTurns.length) {
    augmentParts.push(recentTurns[recentTurns.length - 1]);
  }
  const contextText = augmentParts.join(' ');

  const resolvedEntities = [...new Set([...currentEntities.map((e) => e.canonical), ...(resolutions.length && salient ? [salient.canonical] : [])])];

  return {
    lastTurns: recentTurns,
    current,
    currentIntent: currentSlots.intent,
    resolutions,
    salient: salient ? { canonical: salient.canonical, label: salient.label ?? ENTITY_LABELS[salient.canonical] ?? salient.canonical } : null,
    entityChain: chain,
    summary,
    ctxFp,
    contextText,
    resolvedEntities,
    hasAnaphora: resolutions.length > 0,
  };
}

// 多轮命中率近似式里的「上下文可复用比例」：
// 跟进轮中，上下文能解析出实体且该 (意图,实体) 有规范缓存答案的比例
export function contextReuseRatio(followUps, catalogKeys) {
  // followUps: [{ history, text }]；catalogKeys: Set<string> of `${intent}|${entityCanonical}`
  let reusable = 0;
  for (const f of followUps) {
    const ctx = resolveContext(f.history ?? [], f.text);
    const cur = extractSlots(f.text);
    const intent = cur.intent === 'other' ? extractSlots(ctx.lastTurns[ctx.lastTurns.length - 1] ?? '').intent : cur.intent;
    const ents = ctx.resolvedEntities;
    const ok = ents.some((e) => catalogKeys.has(`${intent}|${e}`)) || catalogKeys.has(`*|${ents[0] ?? ''}`);
    if (ok) reusable++;
  }
  return followUps.length ? reusable / followUps.length : 0;
}
