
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

// 常用双侧 z：α 与检验功效的分位数
const Z_ALPHA = { 0.01: 2.576, 0.05: 1.96, 0.1: 1.645 };
const Z_POWER = { 0.8: 0.842, 0.9: 1.282, 0.95: 1.645 };
function nearestZ(table, target, fallback) {
  const keys = Object.keys(table).map(Number);
  if (table[target] !== undefined) return table[target];
  const k = keys.reduce((best, x) => (Math.abs(x - target) < Math.abs(best - target) ? x : best), keys[0]);
  return table[k] ?? fallback;
}

// 对比样本量由想检测的最小退化反推（两比例检验，每组样本数）：
// n = (zα/2·√(2p(1-p)) + zβ·√(p1(1-p1)+p2(1-p2)))² / d²
export function sampleSizeForDrop({ baseline = 0.9, minDrop = 0.02, alpha = 0.05, power = 0.8 } = {}) {
  if (!(minDrop > 0) || !(baseline > 0) || baseline - minDrop < 0) return -1;
  const za = nearestZ(Z_ALPHA, alpha, 1.96);
  const zb = nearestZ(Z_POWER, power, 0.842);
  const p1 = baseline, p2 = baseline - minDrop;
  const pooled = (p1 + p2) / 2;
  const num = za * Math.sqrt(2 * pooled * (1 - pooled)) + zb * Math.sqrt(p1 * (1 - p1) + p2 * (1 - p2));
  return Math.ceil((num * num) / (minDrop * minDrop));
}

// 评测集要跟着改动同步扩充：新版本针对某类问题优化，就必须把这类样本补进去
export function expandDataset(cases, newCases) {
  const seen = new Set(cases.map((c) => c.id).filter((id) => id !== undefined));
  const added = [];
  for (const c of newCases) {
    if (c.id !== undefined && seen.has(c.id)) continue;
    if (c.id !== undefined) seen.add(c.id);
    added.push(c);
  }
  return { cases: [...cases, ...added], added: added.length };
}

// 分组覆盖：各组样本数，用来发现被优化的类别在评测集里占比不足
export function coverage(cases) {
  const m = new Map();
  for (const c of cases) {
    const k = c.group ?? 'all';
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()].map(([group, n]) => ({ group, n })).sort((a, b) => a.n - b.n);
}

// 同步检查：本次改动触及的每个类别都要在评测集里达到最小样本量，否则分数不代表线上
export function syncCheck(cases, touchedGroups, { minPerGroup = 30 } = {}) {
  const counts = new Map(coverage(cases).map((x) => [x.group, x.n]));
  const missing = [];
  for (const g of touchedGroups) {
    const n = counts.get(g) ?? 0;
    if (n < minPerGroup) missing.push({ group: g, have: n, need: minPerGroup, gap: minPerGroup - n });
  }
  return { ok: missing.length === 0, missing };
}
