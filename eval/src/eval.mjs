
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

// 正态分位数：只给评测集反推常用的几个水平，不引第三方依赖
const Z = { '0.5': 0, '0.2': 0.842, '0.1': 1.282, '0.05': 1.645, '0.025': 1.96, '0.01': 2.326, '0.005': 2.576 };
const LEVELS = Object.keys(Z).map(Number).sort((a, b) => a - b);
function zOf(p) {
  const hit = LEVELS.find((x) => Math.abs(x - p) < 1e-9);
  if (hit === undefined) throw new Error(`unsupported level: ${p}, use one of ${LEVELS.join('/')}`);
  return Z[String(hit)];
}

// 评测集大小反推：由「想检测的最小退化幅度 mde」决定每组样本量（两比例单侧检验，等组）
// n = (z_alpha + z_beta)^2 * [p(1-p) + (p-mde)(1-p+mde)] / mde^2，向上取整
export function sampleSizeForMde({ mde, baseline = 0.9, alpha = 0.05, power = 0.8 } = {}) {
  if (!(mde > 0) || mde >= baseline) return 0;
  if (!(baseline > 0 && baseline <= 1)) return 0;
  const za = zOf(alpha);
  const zb = zOf(1 - power);
  const p2 = baseline - mde;
  const variance = baseline * (1 - baseline) + p2 * (1 - p2);
  return Math.ceil(((za + zb) ** 2) * variance / (mde ** 2));
}

// 上线门禁：改动后掉分超过阈值就拦住；样本量不足时单独标记，避免小样本误放
export function regressionGate(before, after, { maxDrop = 0.02 } = {}) {
  const drop = Math.round((before.score - after.score) * 1e12) / 1e12;
  const blocked = drop > maxDrop;
  return {
    pass: !blocked,
    drop,
    reason: blocked ? 'regression' : 'ok',
    undersized: after.n !== undefined && before.n !== undefined && after.n < before.n,
  };
}
