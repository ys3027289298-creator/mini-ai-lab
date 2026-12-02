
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

// 三个结论（版本过滤时机、生效时间判定、引用粒度）的误差都要在 20% 以内。
// 误差按相对误差算；目标为 0 时相对误差没有意义，只看绝对误差是否为零。
export function withinTolerance(measured, expected, { tolerance = 0.2 } = {}) {
  const err = expected === 0 ? Math.abs(measured) : Math.abs(measured - expected) / Math.abs(expected);
  return { ok: err <= tolerance + 1e-12, error: err, tolerance, measured, expected };
}

// 同一批问句重放两次，引用必须一致；按问句配对，任何一条不同都算不稳定
export function replayConsistency(runA, runB, { keyOf = (x) => x.id, sigOf = (x) => x.citation } = {}) {
  const bMap = new Map(runB.map((x) => [keyOf(x), sigOf(x)]));
  const mismatch = [];
  for (const a of runA) {
    const k = keyOf(a);
    if (!bMap.has(k)) { mismatch.push({ id: k, a: sigOf(a), b: null }); continue; }
    if (sigOf(a) !== bMap.get(k)) mismatch.push({ id: k, a: sigOf(a), b: bMap.get(k) });
  }
  return { stable: mismatch.length === 0, total: runA.length, mismatch };
}
