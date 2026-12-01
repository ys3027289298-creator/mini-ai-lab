
// 工具选择：向量筛候选 → 模型在候选里选；样例高度重合时改按入参结构区分
//
// 三个经验数（误差容忍两成，具体值由数据调参决定，这里是默认起点）：
// 1. RECALL_FLOOR=0.95  筛的召回率下限——筛错了后面全错，阈值放宽、宁多勿少
// 2. MAX_CANDIDATES=10  候选数上限——模型能稳定选择的列表长度，经验十个以内
// 3. 描述长度上限不是常数：descCap = floor(剩余系统提示预算 / 工具数)
//
// 同一批问句筛两次必须得到同样的候选集：向量只建一次、排序带固定次序的
// 并列裁决、得分量化到 1e-6，全程无随机数。

export const RECALL_FLOOR = 0.95; // 召回率下限（接近一；实测调参可上探到 0.99）
export const MAX_CANDIDATES = 10; // 候选数硬上限
export const OVERLAP_COS = 0.9;   // 两样例文本相似度超过它，视为「高度重合」
const EPS = 1e-6;

function normalize(vec) {
  const n = Math.sqrt(vec.reduce((a, x) => a + x * x, 0));
  if (n === 0) return vec.map(() => 0);
  return vec.map((x) => x / n);
}

function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return null;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] ** 2; nb += b[i] ** 2; }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

// 建索引：每个工具的多条「适用场景」样例求平均向量，离线做、只做一次
export async function buildToolIndex(tools, embed) {
  if (typeof embed !== 'function') throw new Error('embed must be a function');
  const indexed = [];
  for (const tool of tools) {
    const examples = tool.examples?.length ? tool.examples : [tool.description ?? tool.name];
    const vecs = [];
    for (const text of examples) vecs.push(normalize(await embed(text)));
    const dim = vecs[0].length;
    const mean = Array.from({ length: dim }, (_, d) => vecs.reduce((a, v) => a + v[d], 0) / vecs.length);
    indexed.push({ name: tool.name, description: tool.description ?? '', schema: tool.schema ?? {}, vec: normalize(mean) });
  }
  return indexed;
}

// 向量筛：阈值截断 + top-k 截断（k=10）。阈值放宽、宁多勿少；被 k 截断时如实标记
export function screen(queryVec, indexed, { threshold = 0.3, maxCandidates = MAX_CANDIDATES } = {}) {
  const q = normalize(queryVec);
  const scored = indexed.map((t, i) => ({
    name: t.name,
    score: Math.round((cosine(q, t.vec) ?? -1) / EPS) * EPS, // 量化消除浮点抖动
    order: i,                                                // 固定并列裁决次序
  }));
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  const passed = scored.filter((x) => x.score >= threshold);
  const truncated = passed.length > maxCandidates;
  return {
    candidates: passed.slice(0, maxCandidates).map((x) => x.name),
    scores: Object.fromEntries(passed.slice(0, maxCandidates).map((x) => [x.name, x.score])),
    truncated,
    dropped: truncated ? passed.slice(maxCandidates).map((x) => x.name) : [],
  };
}

// 召回率：正确工具落在候选集里的比例。被候选数上限挤掉也算漏，宁多勿少要能看见
export function evalRecall(cases, indexed, opts) {
  let hit = 0;
  for (const c of cases) {
    const { candidates } = screen(c.queryVec, indexed, opts);
    if (candidates.includes(c.expect)) hit++;
  }
  return { recall: cases.length ? hit / cases.length : 1, total: cases.length, hit };
}

// 调阈值：从宽到严找第一个仍满足召回下限的阈值——优先宽阈值（宁多勿少）
// 全网格都不达标时返回最宽阈值并标记 ok:false，交给上层加样例或加工具，绝不静默收紧
export function tuneThreshold(cases, indexed, { floor = RECALL_FLOOR, grid } = {}) {
  const steps = grid ?? [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];
  let picked = steps[0];
  for (const threshold of steps) {
    const r = evalRecall(cases, indexed, { threshold });
    if (r.recall >= floor) { picked = threshold; }
  }
  const r = evalRecall(cases, indexed, { threshold: picked });
  return { threshold: picked, ...r, ok: r.recall >= floor };
}

// 描述长度上限：系统提示剩余预算除以工具数，再留 10% 余量给名称/参数等固定开销
export function descCap(remBudget, toolCount, { reserve = 0.1, lenOf = (s) => s.length } = {}) {
  if (!toolCount) return Infinity;
  return Math.floor((remBudget * (1 - reserve)) / toolCount);
}

// 超限检查：描述越长越互相干扰，且会挤占上下文预算
export function overLongDescriptions(tools, remBudget, opts) {
  const cap = descCap(remBudget, tools.length, opts);
  const lenOf = opts?.lenOf ?? ((s) => s.length);
  return tools.filter((t) => lenOf(t.description ?? '') > cap).map((t) => t.name);
}

// 延迟估计：一次查询向量 + 工具数 × 单次向量比对
export function screenLatency(toolCount, { embedMs = 20, compareMs = 0.2 } = {}) {
  return embedMs + toolCount * compareMs;
}

// 入参结构指纹：参数名排序后的「名:类型」列表，结构一致才同指纹
export function schemaSignature(schema) {
  return Object.entries(schema ?? {})
    .map(([k, v]) => `${k}:${v?.type ?? typeof v}`)
    .sort()
    .join('|');
}

// 问句能提供哪些入参：关键词命中即视为可填充。类型不符（要单号给了状态词）不得分
export function schemaScore(schema, entities) {
  const ent = entities ?? {};
  let score = 0;
  for (const [k, spec] of Object.entries(schema ?? {})) {
    const v = ent[k];
    if (v === undefined) continue;
    if (spec?.type && typeof v !== spec.type) continue;
    score += spec.required ? 2 : 1;
  }
  return score;
}

// 按入参结构区分：能被问句实体填得更满、更贴类型的工具胜出；全平票回退给次序
export function disambiguateBySchema(names, indexed, entities) {
  const byName = new Map(indexed.map((t, i) => [t.name, { t, i }]));
  const ranked = names.map((name) => {
    const { t, i } = byName.get(name);
    return { name, score: schemaScore(t.schema, entities), order: i };
  });
  ranked.sort((a, b) => b.score - a.score || a.order - b.order);
  return ranked[0]?.name ?? null;
}

// 样例文本高度重合的工具对：向量筛对它们等于没筛，必须走入参结构区分
export function findIndistinguishable(indexed, { limit = OVERLAP_COS } = {}) {
  const pairs = [];
  for (let i = 0; i < indexed.length; i++) {
    for (let j = i + 1; j < indexed.length; j++) {
      const s = Math.round((cosine(indexed[i].vec, indexed[j].vec) ?? 0) / EPS) * EPS;
      if (s >= limit) pairs.push({ a: indexed[i].name, b: indexed[j].name, score: s });
    }
  }
  pairs.sort((p, q) => q.score - p.score || p.a.localeCompare(q.a) || p.b.localeCompare(q.b));
  return pairs;
}

function hasOverlap(names, indexed, limit) {
  const set = new Set(names);
  return findIndistinguishable(indexed, { limit }).some((p) => set.has(p.a) && set.has(p.b));
}

// 完整选择流程：筛 → 候选里有重合对则按入参结构区分，否则交给模型在候选里选（返回首位）
export function selectTool(queryVec, indexed, entities, opts = {}) {
  const { candidates, scores, truncated, dropped } = screen(queryVec, indexed, opts);
  if (!candidates.length) return { tool: null, candidates, scores, reason: 'empty_candidate' };
  if (hasOverlap(candidates, indexed, opts.overlapLimit ?? OVERLAP_COS)) {
    return { tool: disambiguateBySchema(candidates, indexed, entities), candidates, scores, reason: 'schema' };
  }
  return { tool: candidates[0], candidates, scores, truncated, dropped, reason: 'vector' };
}
