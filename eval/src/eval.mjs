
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

// ---------- 确定性评分 ----------
export function normalizeAnswer(text) {
  return String(text ?? '').toLowerCase().replace(/[\s\p{P}]+/gu, '');
}
export function exactMatch(pred, gold) {
  return String(pred ?? '') === String(gold ?? '');
}
export function normalizedMatch(pred, gold) {
  return normalizeAnswer(pred) === normalizeAnswer(gold);
}

// 跑一批用例：predict(case) 返回模型答案，scorer 判分。
// 全程无随机、无外部状态，同一批 case + 同一个 predict 两次结果逐字一致。
export function scoreCases(cases, predict, { scorer = normalizedMatch } = {}) {
  const results = cases.map((c) => {
    const gold = c.a ?? c.answer ?? c.gold;
    const pred = predict(c);
    const correct = scorer(pred, gold) ? 1 : 0;
    return { id: c.id ?? null, correct, pred, gold };
  });
  const correct = results.reduce((acc, r) => acc + r.correct, 0);
  const n = cases.length;
  return { n, correct, score: n ? correct / n : 0, results };
}

// ---------- 样本量：由想检测的最小提升反推，n 与 δ 平方成反比 ----------
// 标准正态分位数（Acklam 有理逼近，绝对误差 < 1e-9）
export function normInv(p) {
  if (!(p > 0 && p < 1)) throw new Error('normInv: p must be in (0,1)');
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.383577518672690e2, -3.066479806614716e1, 2.506628277459239e0];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838e0, -2.549732539343734e0, 4.374664141464968e0, 2.938163982698783e0];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996e0, 3.754408661907416e0];
  const plow = 0.02425;
  const phigh = 1 - plow;
  let q;
  if (p < plow) {
    q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5])
      / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p <= phigh) {
    q = p - 0.5;
    const r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q
      / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }
  q = Math.sqrt(-2 * Math.log(1 - p));
  return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5])
    / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
}

// 样本量下限（比例估计的置信半宽 <= delta）：
// n = ceil(z_{1-alpha/2}^2 * p(1-p) / delta^2)。p=0.5 最保守。
// 例：delta=0.01（1 个百分点）、alpha=0.05、p=0.5 → n=9604。
export function sampleSizeMargin({ p = 0.5, delta = 0.01, alpha = 0.05 } = {}) {
  if (!(delta > 0 && delta < 1)) throw new Error('sampleSizeMargin: delta must be in (0,1)');
  if (!(p >= 0 && p <= 1)) throw new Error('sampleSizeMargin: p must be in [0,1]');
  const z = normInv(1 - alpha / 2);
  const n = Math.ceil((z * z * p * (1 - p)) / (delta * delta));
  return { n, z, p, delta, alpha, formula: 'n = z^2 p(1-p) / delta^2' };
}

// 单组新样本对比固定基线（基线分数已知、抽样误差忽略），要求 power 功效检出 delta
export function sampleSizeImprovement({ p0 = 0.73, delta = 0.01, alpha = 0.05, power = 0.8, oneSided = false } = {}) {
  const p1 = p0 + delta;
  if (!(delta > 0) || p1 >= 1) throw new Error('sampleSizeImprovement: bad p0/delta');
  const zAlpha = normInv(oneSided ? 1 - alpha : 1 - alpha / 2);
  const zBeta = normInv(power);
  const n = Math.ceil(Math.pow((zAlpha * Math.sqrt(p0 * (1 - p0)) + zBeta * Math.sqrt(p1 * (1 - p1))) / delta, 2));
  return { n, zAlpha, zBeta, p0, p1, delta, alpha, power, oneSided, formula: 'n = ((z_a sqrt(p0q0) + z_b sqrt(p1q1)) / delta)^2' };
}

// 两组独立样本 A/B 对比，返回每组所需 nPerArm 与总计 nTotal
export function sampleSizeTwoProportions({ p1 = 0.73, p2 = 0.74, alpha = 0.05, power = 0.8 } = {}) {
  const delta = Math.abs(p1 - p2);
  if (delta === 0) throw new Error('sampleSizeTwoProportions: p1 and p2 must differ');
  const pBar = (p1 + p2) / 2;
  const zAlpha = normInv(1 - alpha / 2);
  const zBeta = normInv(power);
  const nPerArm = Math.ceil(Math.pow(
    (zAlpha * Math.sqrt(2 * pBar * (1 - pBar)) + zBeta * Math.sqrt(p1 * (1 - p1) + p2 * (1 - p2))) / delta,
    2,
  ));
  return { nPerArm, nTotal: 2 * nPerArm, p1, p2, delta, alpha, power, formula: 'n/arm = ((z_a sqrt(2 pbar qbar) + z_b sqrt(p1q1+p2q2)) / delta)^2' };
}

// 给定 n 时能压住的最小半宽：delta = z sqrt(p(1-p)/n)，即 n 与 delta 平方反比
export function detectableDelta({ n, p = 0.5, alpha = 0.05 } = {}) {
  if (!(n > 0)) throw new Error('detectableDelta: n must be > 0');
  return normInv(1 - alpha / 2) * Math.sqrt((p * (1 - p)) / n);
}

// ---------- 差距分解：每个因素单独控制后测一次差值，差值之和对总差闭环 ----------
// stages 按控制顺序给锚点：[{ factor, score }]，如
// [{factor:'原始固定单轮(含泄漏)', score:0.89},
//  {factor:'剔除泄漏后', score:0.79},
//  {factor:'补多轮评测后', score:0.73}]
// targetScore 是线上抽样分数（0.71），末段差记为 residual（线上噪声）。
export function decomposeGap(stages, { targetScore, tolerance = 0.01 } = {}) {
  if (!Array.isArray(stages) || stages.length < 2) throw new Error('decomposeGap: need >= 2 stages');
  const items = [];
  for (let i = 1; i < stages.length; i++) {
    items.push({
      factor: stages[i].factor ?? `stage${i}`,
      from: stages[i - 1].score,
      to: stages[i].score,
      delta: stages[i - 1].score - stages[i].score,
    });
  }
  const last = stages[stages.length - 1];
  const totalGap = stages[0].score - (targetScore ?? last.score);
  if (targetScore !== undefined) {
    items.push({ factor: 'online_noise', from: last.score, to: targetScore, delta: last.score - targetScore });
  }
  const sumDeltas = items.reduce((acc, x) => acc + x.delta, 0);
  const closureError = Math.abs(sumDeltas - totalGap);
  return { totalGap, items, sumDeltas, closureError, closed: closureError <= tolerance, tolerance };
}

// ---------- 两种评测方式对照：分数漂移 vs 可比性损失 ----------
// 漂移：上报分数相对真实水平 truth 的 RMS 偏差。
// 固定集的漂移主要来自反复使用后的过拟合抬升；新采样的漂移来自抽样波动。
export function scoreDrift({ scores = [], truth } = {}) {
  if (!scores.length) return { rms: 0, meanBias: 0, std: 0 };
  if (truth) {
    const diffs = scores.map((s, i) => s - (truth[i] ?? truth[truth.length - 1]));
    const meanBias = diffs.reduce((a, b) => a + b, 0) / diffs.length;
    const rms = Math.sqrt(diffs.reduce((a, d) => a + d * d, 0) / diffs.length);
    return { rms, meanBias };
  }
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
  const std = Math.sqrt(scores.reduce((a, x) => a + (x - mean) ** 2, 0) / scores.length);
  return { rms: std, meanBias: 0, std };
}

const seOf = (p, n) => Math.sqrt((Math.max(0, p * (1 - p))) / Math.max(1, n));

// 可比性损失：相邻两期分数差里的抽样噪声（分数点）。
// periods: [{ n, score? , correct?, paired? }]；同一固定集配对评测传 paired:true，
// 判分又是确定性的，差值没有抽样噪声，记 0。
export function comparabilityLoss(periods = []) {
  const adj = [];
  for (let i = 1; i < periods.length; i++) {
    const a = periods[i - 1];
    const b = periods[i];
    if (a.paired && b.paired) { adj.push(0); continue; }
    const pa = a.score ?? (a.correct ?? 0) / a.n;
    const pb = b.score ?? (b.correct ?? 0) / b.n;
    adj.push(Math.sqrt(seOf(pa, a.n) ** 2 + seOf(pb, b.n) ** 2));
  }
  return adj.length ? adj.reduce((a, b) => a + b, 0) / adj.length : 0;
}

// 相邻期样本 id 集合的平均 Jaccard 流失率（新采样每期 id 几乎不重叠 → 接近 1）
export function idTurnover(idSets = []) {
  const out = [];
  for (let i = 1; i < idSets.length; i++) {
    const a = new Set(idSets[i - 1]);
    const b = new Set(idSets[i]);
    let inter = 0;
    for (const x of a) if (b.has(x)) inter++;
    const union = a.size + b.size - inter;
    out.push(union ? 1 - inter / union : 0);
  }
  return out.length ? out.reduce((a, b) => a + b, 0) / out.length : 0;
}

// 两种（或多种）评测方式排序：drift 与 comparabilityLoss 都是越小越好。
// 先按两项各自名次求和，并列时按归一化总风险 (drift+comp)/delta 排序，
// delta 是想检测的最小提升（默认 0.01），把两类误差都换算成「几个最小提升」。
export function compareEvalModes(modes, { delta = 0.01 } = {}) {
  const rows = modes.map((m) => {
    const driftResult = m.drift === undefined ? scoreDrift({ scores: m.scores, truth: m.truth }) : { rms: m.drift, meanBias: m.meanBias ?? 0 };
    const drift = driftResult.rms;
    const comp = m.comparabilityLoss ?? comparabilityLoss(m.periods ?? []);
    const turnover = m.turnover ?? (m.idSets ? idTurnover(m.idSets) : 0);
    return { name: m.name, drift, meanBias: driftResult.meanBias ?? 0, comparabilityLoss: comp, turnover, risk: (drift + comp) / delta };
  });
  const byDrift = [...rows].sort((a, b) => a.drift - b.drift || a.name.localeCompare(b.name));
  const byComp = [...rows].sort((a, b) => a.comparabilityLoss - b.comparabilityLoss || a.name.localeCompare(b.name));
  for (const r of rows) {
    r.driftRank = byDrift.findIndex((x) => x.name === r.name) + 1;
    r.comparabilityRank = byComp.findIndex((x) => x.name === r.name) + 1;
    r.rankSum = r.driftRank + r.comparabilityRank;
  }
  const ranked = [...rows].sort(
    (a, b) => a.rankSum - b.rankSum || a.risk - b.risk || a.name.localeCompare(b.name),
  );
  return { delta, rule: 'rankSum(drift, comparabilityLoss)，并列按 (drift+comparabilityLoss)/delta', modes: ranked, choice: ranked[0]?.name ?? null };
}
