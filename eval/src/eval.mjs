
// 评测：指标计算、分组对比、显著性、回归检测
export function precision(tp, fp) {
  if (tp + fp === 0) return 0;
  return tp / (tp + fp);
}
export function recall(tp, fn) {
  if (tp + fn === 0) return 0;
  return tp / (tp + fn);
}
export function f1(p, r) {
  if (p + r === 0) return 0;
  return (2 * p * r) / (p + r);
}

// 分组：按标签聚合，找最差的组
export function byGroup(cases, metric) {
  const g = new Map();
  for (const c of cases) {
    const k = c.group ?? 'all';
    const cur = g.get(k) ?? { group: k, n: 0, sum: 0 };
    cur.n++;
    cur.sum += metric(c);
    g.set(k, cur);
  }
  return [...g.values()].map((x) => ({ group: x.group, n: x.n, score: x.sum / x.n }))
    .sort((a, b) => a.score - b.score);
}

// 回归：新版本在任意分组上掉分超过阈值就报
export function regressions(oldRuns, newRuns, { maxDrop = 0.02 } = {}) {
  const oldMap = new Map(oldRuns.map((r) => [r.group, r.score]));
  const bad = [];
  for (const r of newRuns) {
    const prev = oldMap.get(r.group);
    if (prev === undefined) continue;
    if (prev - r.score > maxDrop) bad.push({ group: r.group, from: prev, to: r.score, drop: prev - r.score });
  }
  return bad.sort((a, b) => b.drop - a.drop);
}

// 显著性：样本少时差异不可信
export function significant(a, b, { threshold = 0.05 } = {}) {
  const diff = Math.abs(a.score - b.score);
  const se = Math.sqrt((a.score * (1 - a.score)) / Math.max(1, a.n) + (b.score * (1 - b.score)) / Math.max(1, b.n));
  if (se === 0) return diff > 0;
  return diff / se > 1.96;
}

// 排序质量 NDCG@k：relevance 支持 Map、{id: 等级} 对象或 [id, grade] 数组，等级为 0..n
function toRelMap(relevance) {
  if (relevance instanceof Map) return new Map([...relevance].map(([k, v]) => [String(k), Number(v) || 0]));
  if (Array.isArray(relevance)) return new Map(relevance.map(([id, g]) => [String(id), Number(g) || 0]));
  return new Map(Object.entries(relevance ?? {}).map(([k, v]) => [String(k), Number(v) || 0]));
}

export function dcgAtK(rankedIds, relevance, k = rankedIds.length) {
  const rel = toRelMap(relevance);
  return rankedIds.slice(0, k).reduce((sum, id, i) => {
    const g = rel.get(String(id)) ?? 0;
    return sum + (Math.pow(2, g) - 1) / Math.log2(i + 2);
  }, 0);
}

export function ndcgAtK(rankedIds, relevance, k = rankedIds.length) {
  const rel = toRelMap(relevance);
  const ideal = [...rel.values()].filter((g) => g > 0).sort((a, b) => b - a).slice(0, k);
  const idcg = ideal.reduce((sum, g, i) => sum + (Math.pow(2, g) - 1) / Math.log2(i + 2), 0);
  if (idcg === 0) return 0;
  return dcgAtK(rankedIds, rel, k) / idcg;
}

// 确定性切换的相对效果变化：(基线 - 新方案) / 基线；负值表示新方案更好
export function relativeQualityDrop(baseline, candidate) {
  if (!Number.isFinite(baseline) || baseline === 0) return candidate === 0 ? 0 : 1;
  return (baseline - candidate) / baseline;
}

// 损失预算门禁：相对下降不超过 budget（题目容忍度 = 两成 = 0.20）
export function passesLossBudget(baseline, candidate, budget = 0.2) {
  return relativeQualityDrop(baseline, candidate) <= budget + 1e-12;
}
