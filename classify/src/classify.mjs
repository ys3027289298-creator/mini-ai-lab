
// 分类上线后的一组工程问题：类别加权、代价驱动的单类阈值、多标签、互斥组、容差与可复现
// 所有函数都是纯函数：同一批样本重放任意次，结果一致

// 类加权权重：w_c = N / (K * n_c)，样本越少权重越大
// counts: { 类别: 样本量 }；样本量为 0 的类权重为 Infinity（该类没有任何学习依据）
export function classWeights(counts) {
  const entries = Object.entries(counts ?? {});
  const K = entries.length;
  const N = entries.reduce((sum, [, n]) => sum + Math.max(0, n), 0);
  if (!K || !N) return {};
  return Object.fromEntries(
    entries.map(([label, n]) => [label, n > 0 ? N / (K * n) : Infinity]),
  );
}

// 复核流程定代价：每条 case 花的人力（分钟）按时薪折算成钱
// multiplier 用于漏判引发的额外处置（如工单升级、资金追回）
export function reviewCost({ minutes, hourlyRate, multiplier = 1 } = {}) {
  if (!Number.isFinite(minutes) || !Number.isFinite(hourlyRate)) return 0;
  return (minutes / 60) * hourlyRate * multiplier;
}

// 单点期望损失：漏判数 * 漏判代价 + 误报数 * 误报代价，除以该点样本总数
function lossAt(point, { miss, falseAlarm }) {
  const { tp = 0, fp = 0, fn = 0, tn = 0 } = point;
  const total = tp + fp + fn + tn;
  if (!total) return Infinity;
  return (fn * miss + fp * falseAlarm) / total;
}

// 整条阈值-损失曲线，供排查为什么选了这个阈值
export function expectedLossCurve(points, costs) {
  return (points ?? []).map((p) => ({ threshold: p.threshold, loss: lossAt(p, costs) }));
}

// 按「期望损失最小」选阈值，而不是按总体准确率最高
// points: 验证集上每个候选阈值的混淆矩阵计数 { threshold, tp, fp, fn, tn }
// costs: { miss: 漏判一条的代价, falseAlarm: 误报一条的代价 }
export function pickThreshold(points, costs) {
  if (!Array.isArray(points) || !points.length) return null;
  let best = null;
  for (const p of points) {
    const loss = lossAt(p, costs);
    if (best === null || loss < best.loss) best = { threshold: p.threshold, loss };
  }
  return best;
}

// 每一类单独设阈值。curves: { 类别: 该类的 points }；costs 可按类给，也可全局给
// 资金类误报代价高 -> 阈值抬高（保精确率）；安全类漏判代价高 -> 阈值压低（保召回率）
export function perClassThresholds(curves, costs) {
  const global = costs?.miss !== undefined ? costs : { miss: 1, falseAlarm: 1 };
  return Object.fromEntries(
    Object.entries(curves ?? {}).map(([label, points]) => [
      label,
      pickThreshold(points, costs?.[label] ?? global)?.threshold,
    ]),
  );
}

// 不引入货币代价时的折中：Fβ。beta < 1 偏精确率（资金），beta > 1 偏召回率（安全）
export function fbetaThreshold(points, beta = 1) {
  let best = null;
  const b2 = beta * beta;
  for (const p of points ?? []) {
    const precision = p.tp + p.fp ? p.tp / (p.tp + p.fp) : 0;
    const recall = p.tp + p.fn ? p.tp / (p.tp + p.fn) : 0;
    const score = precision + recall
      ? ((1 + b2) * precision * recall) / (b2 * precision + recall)
      : 0;
    if (best === null || score > best.score) best = { threshold: p.threshold, score };
  }
  return best;
}

// 互斥组约束：同组内只留分数最高的，picked 已按分数降序，平局时顺序稳定
function applyMutex(picked, groups) {
  const dropped = new Set();
  for (const group of groups) {
    const members = picked.filter(([label]) => group.includes(label) && !dropped.has(label));
    for (const [label] of members.slice(1)) dropped.add(label);
  }
  return picked.filter(([label]) => !dropped.has(label));
}

// 对外的互斥组解析：labels + 各类分数 -> 按分数降序保留同组最高分
export function resolveMutexGroups(labels, scores, groups) {
  const picked = labels
    .map((label) => [label, scores?.[label] ?? 0])
    .sort((a, b) => b[1] - a[1]);
  return applyMutex(picked, groups ?? []).map(([label]) => label);
}

// 阈值判定：支持单类阈值映射、多标签（阈值整体下调）、互斥组
export function decide(scores, {
  threshold = 0.5,
  thresholds = null,       // { 类别: 单类阈值 }，给了就覆盖统一阈值
  multiLabel = false,
  multiLabelFactor = 0.85, // 多标签时每类分数被其他类分走一部分，阈值乘以下调因子
  maxLabels = 3,
  mutexGroups = [],
} = {}) {
  const entries = Object.entries(scores ?? {}).filter(([, v]) => Number.isFinite(v));
  if (!entries.length) return { labels: [], rejected: true, reason: 'empty' };
  const sorted = entries.sort((a, b) => b[1] - a[1]);
  const cut = (label) => {
    const t = thresholds?.[label] ?? threshold;
    return multiLabel ? t * multiLabelFactor : t;
  };
  const passed = sorted.filter(([label, v]) => v >= cut(label));
  if (!passed.length) {
    const [top, score] = sorted[0];
    return { labels: [], rejected: true, reason: 'low_confidence', top, score };
  }
  const picked = mutexGroups.length ? applyMutex(passed, mutexGroups) : passed;
  if (!multiLabel) return { labels: [picked[0][0]], rejected: false, score: picked[0][1] };
  const limited = picked.slice(0, maxLabels);
  return { labels: limited.map(([label]) => label), rejected: false, score: limited[0][1] };
}

// 可复现：同一批样本重放两次必须给出同样的分类结果（CI 里当回归护栏用）
export function replayBatch(batch, options = {}) {
  const run = () => batch.map((scores) => decide(scores, options));
  const first = run();
  const second = run();
  return { ok: JSON.stringify(first) === JSON.stringify(second), first, second };
}

// 数值结论的两成容差：权重、阈值这类数值，相对误差 <= tol 即算通过
export function numericTolerance(estimated, reference, tol = 0.2) {
  const perItem = {};
  let ok = true;
  for (const [key, ref] of Object.entries(reference ?? {})) {
    const value = estimated?.[key];
    const relErr = ref === 0 ? Math.abs(value ?? 0) : Math.abs((value ?? 0) - ref) / Math.abs(ref);
    const pass = relErr <= tol;
    ok = ok && pass;
    perItem[key] = { value, ref, relErr, ok: pass };
  }
  return { ok, perItem };
}

// 互斥组划分的两成容差：按 label 对的「是否同组」分歧比例衡量划分差异
export function partitionTolerance(estimatedGroups, referenceGroups, tol = 0.2) {
  const groupOf = (groups) => {
    const map = new Map();
    groups.forEach((group, i) => group.forEach((label) => map.set(label, i)));
    return map;
  };
  const a = groupOf(estimatedGroups ?? []);
  const b = groupOf(referenceGroups ?? []);
  const labels = [...new Set([...a.keys(), ...b.keys()])];
  let pairs = 0;
  let disagree = 0;
  for (let i = 0; i < labels.length; i++) {
    for (let j = i + 1; j < labels.length; j++) {
      if (!a.has(labels[i]) || !a.has(labels[j]) || !b.has(labels[i]) || !b.has(labels[j])) continue;
      pairs++;
      const togetherA = a.get(labels[i]) === a.get(labels[j]);
      const togetherB = b.get(labels[i]) === b.get(labels[j]);
      if (togetherA !== togetherB) disagree++;
    }
  }
  const relErr = pairs ? disagree / pairs : 0;
  return { ok: relErr <= tol, relErr, disagree, pairs };
}

// 三个结论（加权权重、单类阈值、互斥组划分）合起来校验，误差各不超过两成
export function threeNumbersCheck(estimated, reference, tol = 0.2) {
  const weights = numericTolerance(estimated.weights ?? {}, reference.weights ?? {}, tol);
  const thresholds = numericTolerance(estimated.thresholds ?? {}, reference.thresholds ?? {}, tol);
  const groups = partitionTolerance(estimated.groups ?? [], reference.groups ?? [], tol);
  return { ok: weights.ok && thresholds.ok && groups.ok, weights, thresholds, groups };
}

// 两条路对照：加权训练改模型（每次调整都要重训），后处理调阈值改输出（改配置即生效）
// 按训练成本与调整灵活性两个指标，结合调整频次给出推荐
export function strategyComparison({ retrainCost = 10, posthocCost = 1, adjustments = 4 } = {}) {
  const weightedTraining = {
    strategy: 'weighted_training',
    changesModel: true,
    trainCost: retrainCost,
    flexibility: 'low',
    quarterlyCost: retrainCost * adjustments,
  };
  const posthocThreshold = {
    strategy: 'posthoc_threshold',
    changesModel: false,
    trainCost: 0,
    flexibility: 'high',
    quarterlyCost: posthocCost * adjustments,
  };
  return {
    options: [weightedTraining, posthocThreshold],
    recommend: posthocThreshold.quarterlyCost <= weightedTraining.quarterlyCost
      ? 'posthoc_threshold'
      : 'weighted_training',
  };
}

// 校准：模型给的分数普遍偏高，要把「说有 0.9」映射到「真有 0.6」
export function calibrate(score, { slope = 0.7, bias = 0 } = {}) {
  const s = slope * score + bias;
  return Math.max(0, Math.min(1, s));
}

// 互斥对（旧接口，按出现顺序保留前者）；新逻辑请用带分数的 resolveMutexGroups
export function resolveExclusive(labels, exclusivePairs) {
  const set = new Set(labels);
  for (const [a, b] of exclusivePairs) {
    if (set.has(a) && set.has(b)) set.delete(b);
  }
  return [...set];
}

// 样本不均衡的启发式阈值（旧接口）；有验证集曲线时应改用代价驱动的 pickThreshold
export function perClassThreshold(base, support, { minSupport = 50 } = {}) {
  if (support >= minSupport) return base;
  // 样本越少阈值越低，但最低不低于基础值的一半
  const factor = 0.5 + 0.5 * (support / minSupport);
  return Math.max(base * 0.5, base * factor);
}
