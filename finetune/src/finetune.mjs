
// 微调：数据配比、学习率调度、早停、过拟合判定
export function sampleRatio(datasets, total) {
  const sum = datasets.reduce((a, d) => a + d.weight, 0);
  if (!(sum > 0) || total <= 0) return [];
  return datasets.map((d) => ({ name: d.name, n: Math.floor((d.weight / sum) * total) }));
}

// 学习率：warmup 后余弦衰减，直接上高学习率会发散
export function lrAt(step, { base = 1e-5, warmup = 100, totalSteps = 1000 } = {}) {
  if (step < 0 || totalSteps <= 0) return -1;
  if (step < warmup) return base * (step / warmup);
  const p = (step - warmup) / Math.max(1, totalSteps - warmup);
  return base * 0.5 * (1 + Math.cos(Math.PI * Math.min(1, p)));
}

// 早停：验证损失连续 N 轮不降就停
export function shouldStop(losses, { patience = 3 } = {}) {
  if (losses.length < patience + 1) return { stop: false };
  let best = Infinity, bestAt = 0;
  for (let i = 0; i < losses.length; i++) if (losses[i] < best) { best = losses[i]; bestAt = i; }
  const waited = losses.length - 1 - bestAt;
  return { stop: waited >= patience, waited, best };
}

// 过拟合：训练降但验证涨，差距拉大就是过拟合
export function overfitting(train, valid, { gap = 0.1 } = {}) {
  if (train.length < 2 || valid.length < 2) return { overfit: false };
  const dt = train[train.length - 1] - train[0];
  const dv = valid[valid.length - 1] - valid[0];
  const g = valid[valid.length - 1] - train[train.length - 1];
  return { overfit: dt < 0 && dv > 0 && g > gap, gap: g, trainDelta: dt, validDelta: dv };
}
