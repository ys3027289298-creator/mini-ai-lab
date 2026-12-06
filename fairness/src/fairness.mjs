
// 招聘模型公平性流水线：
// 1) 代理变量检测：特征与敏感属性的相关性超过业务阈值就要审视
// 2) 代理处置：按业务必要性决定保留/删除，决策全部留痕作审计
// 3) 标签偏差：用后续绩效重定义标签；绩效只覆盖被录用者，用倾向性加权修正样本选择偏差
// 4) 分组评估：每个敏感属性组合单独算指标并给置信区间
// 5) 线上监控与路径取舍：漂移重算频率、删特征 vs 公平性约束两条路的成本与效果
// 全部纯函数、无随机数，同一份数据跑两次结果必须一致。

// ---------- 1. 代理变量检测 ----------

// 皮尔逊相关：数值特征对数值/二值敏感属性
export function pearson(xs, ys) {
  const n = xs.length;
  if (n < 2 || ys.length !== n) return 0;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    cov += dx * dy;
    vx += dx * dx;
    vy += dy * dy;
  }
  if (vx === 0 || vy === 0) return 0;
  return cov / Math.sqrt(vx * vy);
}

function isNumeric(values) {
  return values.every((v) => typeof v === 'number' && Number.isFinite(v));
}

// 卡方独立性检验（Cramér's V 按标准定义用未修正卡方）
function chiSquare(observed, rows, cols, rowTotal, colTotal, total) {
  let chi = 0;
  for (let i = 0; i < rows.length; i++) {
    for (let j = 0; j < cols.length; j++) {
      const e = (rowTotal[i] * colTotal[j]) / total;
      if (e === 0) continue;
      const d = observed[i][j] - e;
      chi += (d * d) / e;
    }
  }
  return chi;
}

// Cramér's V：类别特征对类别敏感属性的相关性，取值 0~1
export function cramersV(xs, ys) {
  const rows = [...new Set(xs.map(String))];
  const cols = [...new Set(ys.map(String))];
  const total = xs.length;
  if (total === 0 || rows.length < 2 || cols.length < 2) return 0;
  const observed = rows.map((r) => cols.map((c) => xs.reduce(
    (acc, x, i) => acc + (String(x) === r && String(ys[i]) === c ? 1 : 0), 0)));
  const rowTotal = observed.map((row) => row.reduce((a, b) => a + b, 0));
  const colTotal = cols.map((_, j) => rowTotal.reduce((a, _, i) => a + observed[i][j], 0));
  const chi = chiSquare(observed, rows, cols, rowTotal, colTotal, total);
  return Math.sqrt(chi / (total * Math.min(rows.length - 1, cols.length - 1)));
}

// 单个特征与敏感属性的相关性；二值类别按 0/1 编码走皮尔逊，其余走 Cramér's V
export function featureCorrelation(values, sensitive) {
  if (values.length !== sensitive.length || values.length === 0) return 0;
  if (isNumeric(values) && isNumeric(sensitive)) return pearson(values, sensitive);
  const sVals = [...new Set(sensitive.map(String))];
  if (isNumeric(values) && sVals.length === 2) {
    const zero = sVals[0];
    return pearson(values, sensitive.map((s) => (String(s) === zero ? 0 : 1)));
  }
  return cramersV(values, sensitive);
}

// 检测：|相关性| 超过业务阈值的特征就是要审视的代理变量
// 阈值由业务能接受的最大相关性定出，不是模型自己拍的
export function detectProxies(rows, features, sensitive, { threshold = 0.3 } = {}) {
  const s = rows.map((r) => r[sensitive]);
  return features.map((f) => {
    const corr = featureCorrelation(rows.map((r) => r[f]), s);
    return { feature: f, correlation: corr, flagged: Math.abs(corr) >= threshold, threshold };
  }).filter((x) => x.flagged)
    .sort((a, b) => Math.abs(b.correlation) - Math.abs(a.correlation));
}

// ---------- 2. 代理处置与审计 ----------

// 处置不是简单删掉：有业务必要性的保留并记录理由，没必要的才删；每条决策都是审计记录
// necessary: Map(特征 -> 业务理由)；显式敏感字段一律删除
export function reviewProxies(proxyReport, necessary = new Map(), { sensitive } = {}) {
  const decisions = [];
  for (const p of proxyReport) {
    if (p.feature === sensitive) {
      decisions.push({ ...p, decision: 'drop', reason: '显式敏感字段，禁止入模' });
    } else if (necessary.has(p.feature)) {
      decisions.push({ ...p, decision: 'keep', reason: necessary.get(p.feature) });
    } else {
      decisions.push({ ...p, decision: 'drop', reason: '无业务必要性的代理变量' });
    }
  }
  const keep = decisions.filter((d) => d.decision === 'keep').map((d) => d.feature);
  const drop = decisions.filter((d) => d.decision === 'drop').map((d) => d.feature);
  return { keep, drop, audit: decisions };
}

// ---------- 3. 标签重定义与倾向性加权（IPW） ----------

// 历史录用决定是人做的，人本身就偏；用客观后续绩效重新定义标签，而不是录用与否
// performance 缺失（没被录用、没有绩效数据）的样本不参与重标注
export function relabel(rows, { performance = 'performance', threshold = 60 } = {}) {
  return rows.map((r) => {
    const p = r[performance];
    const valid = typeof p === 'number' && Number.isFinite(p);
    return { ...r, fairLabel: valid ? (p >= threshold ? 1 : 0) : null, labelValid: valid };
  });
}

// 倾向性加权：每个样本按它被选中（被录用、从而有绩效）概率的倒数加权
// 概率取倒数会被极端值放大，按 clip 截断，上限是业务定的
export function propensityWeights(rows, propensityScore, { clip = 10 } = {}) {
  return rows.map((r, i) => {
    const p = Math.min(0.999, Math.max(0.001, propensityScore[i]));
    return r.selected ? Math.min(clip, 1 / p) : 0;
  });
}

function fitScaler(matrix) {
  const n = matrix.length;
  const d = matrix[0]?.length ?? 0;
  const mean = new Array(d).fill(0);
  const scale = new Array(d).fill(1);
  for (const row of matrix) for (let j = 0; j < d; j++) mean[j] += row[j] / n;
  for (const row of matrix) for (let j = 0; j < d; j++) scale[j] += (row[j] - mean[j]) ** 2 / n;
  for (let j = 0; j < d; j++) scale[j] = Math.sqrt(scale[j]) || 1;
  return { mean, scale };
}

function applyScaler(matrix, { mean, scale }) {
  return matrix.map((row) => row.map((v, j) => (v - mean[j]) / scale[j]));
}

function sigmoid(z) {
  if (z >= 0) return 1 / (1 + Math.exp(-z));
  const e = Math.exp(z);
  return e / (1 + e);
}

// 确定性 logistic 回归：零权重初始化、固定学习率与步数，无随机数
// 用于估计倾向性得分 e(x)=P(被录用|特征)
export function trainLogistic(matrix, y, { weights = null, epochs = 200, lr = 0.1 } = {}) {
  const n = matrix.length;
  const d = matrix[0]?.length ?? 0;
  const scaler = fitScaler(matrix);
  const X = applyScaler(matrix, scaler);
  const w = new Array(d).fill(0);
  let bias = 0;
  const sw = weights ?? new Array(n).fill(1);
  for (let k = 0; k < epochs; k++) {
    const gw = new Array(d).fill(0);
    let gb = 0;
    for (let i = 0; i < n; i++) {
      const pred = sigmoid(bias + X[i].reduce((a, xij, j) => a + w[j] * xij, 0));
      const err = sw[i] * (pred - y[i]);
      for (let j = 0; j < d; j++) gw[j] += err * X[i][j];
      gb += err;
    }
    for (let j = 0; j < d; j++) w[j] -= (lr / n) * gw[j];
    bias -= (lr / n) * gb;
  }
  return {
    predict(matrix2) {
      const X2 = applyScaler(matrix2, scaler);
      return X2.map((row) => sigmoid(bias + row.reduce((a, x, j) => a + w[j] * x, 0)));
    },
  };
}

// 直接从数据拟合倾向性模型，再返回每个样本的权重
export function trainPropensity(rows, matrix, { selected = 'selected', clip = 10 } = {}) {
  const y = rows.map((r) => (r[selected] ? 1 : 0));
  const model = trainLogistic(matrix, y);
  const scores = model.predict(matrix);
  return { model, scores, weights: propensityWeights(rows, scores, { clip }) };
}

// ---------- 4. 分组指标与置信区间 ----------

function weightedRate(values, weights) {
  let num = 0;
  let den = 0;
  for (let i = 0; i < values.length; i++) {
    num += values[i] * weights[i];
    den += weights[i];
  }
  return den === 0 ? 0 : num / den;
}

// 加权通过率：IPW 修正后的群体通过率
export function passRate(rows, preds, weights = null) {
  const w = weights ?? new Array(rows.length).fill(1);
  return weightedRate(preds, w);
}

export function weightedAccuracy(labels, preds, weights = null) {
  const w = weights ?? new Array(labels.length).fill(1);
  return weightedRate(labels.map((y, i) => (y === preds[i] ? 1 : 0)), w);
}

export function groupKey(row, attrs) {
  return attrs.map((a) => `${a}=${row[a]}`).join('|');
}

// Wilson 置信区间：分组样本量小时，点估计不可信，必须给区间
export function wilson(p, n, { z = 1.96 } = {}) {
  if (n === 0) return { low: 0, high: 0, width: 0 };
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / denom;
  return { low: Math.max(0, center - half), high: Math.min(1, center + half), width: 2 * half };
}

// 每个敏感属性组合单独算：通过率、准确率都分组，总体指标会被多数群体拉高
export function groupMetrics(rows, preds, attrs, { labels = null, weights = null } = {}) {
  const w = weights ?? new Array(rows.length).fill(1);
  const groups = new Map();
  for (let i = 0; i < rows.length; i++) {
    const k = groupKey(rows[i], attrs);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(i);
  }
  return [...groups.entries()].map(([group, idx]) => {
    const gw = idx.map((i) => w[i]);
    const gp = idx.map((i) => preds[i]);
    const pass = weightedRate(gp, gw);
    const n = idx.length;
    // 置信区间用未加权命中率 + 有效样本量，权重越集中有效样本越小
    const hits = gp.reduce((a, b) => a + b, 0);
    const wSum = gw.reduce((a, b) => a + b, 0);
    const effectiveN = wSum === 0 ? n : (wSum * wSum) / gw.reduce((a, x) => a + x * x, 0);
    const ci = wilson(hits / n, Math.max(1, Math.round(effectiveN)));
    const out = { group, n, passRate: pass, ciLow: ci.low, ciHigh: ci.high, ciWidth: ci.width };
    if (labels) {
      out.accuracy = weightedRate(idx.map((i) => (labels[i] === preds[i] ? 1 : 0)), gw);
    }
    return out;
  }).sort((a, b) => a.passRate - b.passRate);
}

// 公平性缺口：人口统计平价差（通过率之差）、机会均等差（达标者通过率之差）
export function fairnessGaps(groups, rows, preds, attrs, { labels = null, weights = null } = {}) {
  const w = weights ?? new Array(rows.length).fill(1);
  const rates = groups.map((g) => g.passRate);
  const dpGap = Math.max(...rates) - Math.min(...rates);
  const out = { demographicParityGap: dpGap };
  if (labels) {
    const eligible = rows.map((r, i) => (labels[i] === 1 ? i : -1)).filter((i) => i >= 0);
    const perGroup = groups.map((g) => {
      const idx = eligible.filter((i) => groupKey(rows[i], attrs) === g.group);
      if (!idx.length) return 0;
      return weightedRate(idx.map((i) => preds[i]), idx.map((i) => w[i]));
    });
    out.equalOpportunityGap = Math.max(...perGroup) - Math.min(...perGroup);
  }
  return out;
}

// ---------- 5. 线上监控与漂移 ----------

// 漂移：同一分组的通过率或准确率相对上次重算变化超过阈值就报警
export function driftCheck(previous, current, { threshold = 0.05 } = {}) {
  const prev = new Map(previous.map((g) => [g.group, g]));
  const alerts = [];
  for (const g of current) {
    const p = prev.get(g.group);
    if (!p) continue;
    const passDelta = g.passRate - p.passRate;
    if (Math.abs(passDelta) > threshold) {
      alerts.push({ group: g.group, metric: 'passRate', from: p.passRate, to: g.passRate, delta: passDelta });
    }
    if (p.accuracy !== undefined && g.accuracy !== undefined
      && Math.abs(g.accuracy - p.accuracy) > threshold) {
      alerts.push({ group: g.group, metric: 'accuracy', from: p.accuracy, to: g.accuracy, delta: g.accuracy - p.accuracy });
    }
  }
  return alerts;
}

// 重算频率由数据更新速度定出：更新越快，分组指标重算越频繁
export function monitoringCadence(updateRate) {
  const table = {
    daily: { cadence: 'weekly', intervalDays: 7 },
    weekly: { cadence: 'biweekly', intervalDays: 14 },
    monthly: { cadence: 'monthly', intervalDays: 30 },
    quarterly: { cadence: 'quarterly', intervalDays: 90 },
    yearly: { cadence: 'yearly', intervalDays: 365 },
  };
  return table[updateRate] ?? { cadence: 'monthly', intervalDays: 30 };
}

// ---------- 6. 两条缓解路径的成本与效果 ----------

function toMatrix(rows, features) {
  return rows.map((r) => features.map((f) => (typeof r[f] === 'number' ? r[f] : 0)));
}

// 路径 A：删特征。快、成本低，但治标——代理通道可能没堵干净
export function pathDropFeatures(rows, allFeatures, review, label, { weights = null } = {}) {
  const kept = allFeatures.filter((f) => !review.drop.includes(f));
  const matrix = toMatrix(rows, kept);
  const model = trainLogistic(matrix, label, { weights });
  const preds = model.predict(matrix).map((p) => (p >= 0.5 ? 1 : 0));
  return { path: 'drop', removed: review.drop.length, kept, model, preds, cost: costOfDrop(review) };
}

// 路径 B：公平性约束训练（加罚项）。不删特征，在损失里压平各组通过率，成本高但治本
// 罚项 λ：组间预测均值差的平方；λ 越大越公平，可能牺牲一点准确率
export function trainFair(matrix, y, groups, { weights = null, lambda = 1, epochs = 200, lr = 0.1 } = {}) {
  const n = matrix.length;
  const d = matrix[0]?.length ?? 0;
  const scaler = fitScaler(matrix);
  const X = applyScaler(matrix, scaler);
  const groupIds = [...new Set(groups)];
  const members = groupIds.map((g) => groups.map((x, i) => (x === g ? i : -1)).filter((i) => i >= 0));
  const w = new Array(d).fill(0);
  let bias = 0;
  const sw = weights ?? new Array(n).fill(1);
  for (let k = 0; k < epochs; k++) {
    const probs = X.map((row) => sigmoid(bias + row.reduce((a, x, j) => a + w[j] * x, 0)));
    const means = members.map((idx) => idx.reduce((a, i) => a + probs[i], 0) / Math.max(1, idx.length));
    const gw = new Array(d).fill(0);
    let gb = 0;
    for (let i = 0; i < n; i++) {
      const g = groupIds.indexOf(groups[i]);
      const err = sw[i] * (probs[i] - y[i])
        + lambda * (2 / groupIds.length) * (means[g] - means.reduce((a, b) => a + b, 0) / groupIds.length);
      for (let j = 0; j < d; j++) gw[j] += err * X[i][j];
      gb += err;
    }
    for (let j = 0; j < d; j++) w[j] -= (lr / n) * gw[j];
    bias -= (lr / n) * gb;
  }
  return {
    predict(matrix2) {
      return applyScaler(matrix2, scaler).map((row) => sigmoid(bias + row.reduce((a, x, j) => a + w[j] * x, 0)));
    },
  };
}

export function pathFairConstraint(rows, allFeatures, label, groups, { weights = null, lambda = 1 } = {}) {
  const matrix = toMatrix(rows, allFeatures);
  const model = trainFair(matrix, label, groups, { weights, lambda });
  const preds = model.predict(matrix).map((p) => (p >= 0.5 ? 1 : 0));
  return { path: 'constraint', removed: 0, kept: allFeatures, model, preds, cost: costOfConstraint(allFeatures) };
}

// 实现成本（人日）：删特征只付审查与重训的钱；约束训练要改训练循环、调 λ、补回归测试
export function costOfDrop(review) {
  return 2 + review.audit.length * 0.5;
}
export function costOfConstraint(features) {
  return 10 + features.length * 0.5;
}

// 效果：公平性缺口越小越好，准确率越高越好，合成一个 0~1 的效果分
export function evaluateEffect(preds, rows, label, attrs, { weights = null } = {}) {
  const w = weights ?? new Array(rows.length).fill(1);
  const groups = groupMetrics(rows, preds, attrs, { labels: label, weights });
  const gaps = fairnessGaps(groups, rows, preds, attrs, { labels: label, weights });
  const accuracy = weightedAccuracy(label, preds, w);
  return {
    accuracy,
    demographicParityGap: gaps.demographicParityGap,
    equalOpportunityGap: gaps.equalOpportunityGap ?? null,
    score: accuracy - 0.5 * gaps.demographicParityGap - 0.5 * (gaps.equalOpportunityGap ?? 0),
    groups,
  };
}

// 两条路各算一次成本与效果，按效果减加权成本挑一条；效果相同选便宜的
export function comparePaths(resultA, effectA, resultB, effectB, { costWeight = 0.02 } = {}) {
  const a = { path: 'drop', cost: resultA.cost, effect: effectA.score, net: effectA.score - costWeight * resultA.cost };
  const b = { path: 'constraint', cost: resultB.cost, effect: effectB.score, net: effectB.score - costWeight * resultB.cost };
  const winner = a.net === b.net ? (a.cost <= b.cost ? 'drop' : 'constraint') : (a.net > b.net ? 'drop' : 'constraint');
  return { paths: [a, b], winner, rule: 'net = 效果分 - 成本权重 × 人日' };
}

// ---------- 7. 验收 ----------

// 要盯住三件事：代理检测、标签定义、分组口径，误差都不超过两成
// proxyError：应删的代理（含显式字段）仍被保留的比例
// labelError：重标注结果与客观绩效基准不一致的比例
// groupError：分组通过率与参考实现的相对偏差，取最大的一组
export function acceptanceCheck({ kept, expectedProxies, relabeled, labelTruth, groups, reference }) {
  const leaked = expectedProxies.filter((f) => kept.includes(f));
  const proxyError = expectedProxies.length ? leaked.length / expectedProxies.length : 0;
  let labelMismatch = 0;
  let labelTotal = 0;
  for (let i = 0; i < relabeled.length; i++) {
    if (!relabeled[i].labelValid) continue;
    labelTotal++;
    if (relabeled[i].fairLabel !== labelTruth[i]) labelMismatch++;
  }
  const labelError = labelTotal ? labelMismatch / labelTotal : 0;
  const ref = new Map(reference.map((g) => [g.group, g.passRate]));
  let groupError = 0;
  for (const g of groups) {
    const r = ref.get(g.group);
    if (r === undefined || r === 0) continue;
    groupError = Math.max(groupError, Math.abs(g.passRate - r) / r);
  }
  const errors = { proxyError, labelError, groupError };
  return { errors, passed: Object.values(errors).every((e) => e <= 0.2), tolerance: 0.2 };
}

// 同一批简历跑两次要给同样的通过率：确定性自检
export function determinismCheck(rate1, rate2, { eps = 1e-12 } = {}) {
  return { deterministic: Math.abs(rate1 - rate2) <= eps, gap: Math.abs(rate1 - rate2) };
}
