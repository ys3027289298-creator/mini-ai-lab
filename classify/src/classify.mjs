
// 分类：阈值判定、多标签、拒识、置信度校准
export function decide(scores, { threshold = 0.5, multiLabel = false, maxLabels = 3 } = {}) {
  const entries = Object.entries(scores ?? {}).filter(([, v]) => Number.isFinite(v));
  if (!entries.length) return { labels: [], rejected: true, reason: 'empty' };
  const sorted = entries.sort((a, b) => b[1] - a[1]);
  const top = sorted[0];
  if (top[1] < threshold) return { labels: [], rejected: true, reason: 'low_confidence', top: top[0], score: top[1] };
  if (!multiLabel) return { labels: [top[0]], rejected: false, score: top[1] };
  const picked = sorted.filter(([, v]) => v >= threshold).slice(0, maxLabels);
  return { labels: picked.map(([k]) => k), rejected: false, score: picked[0][1] };
}

// 校准：模型给的分数普遍偏高，要把「说有 0.9」映射到「真有 0.6」
export function calibrate(score, { slope = 0.7, bias = 0 } = {}) {
  const s = slope * score + bias;
  return Math.max(0, Math.min(1, s));
}

// 互斥：有些类别不能同时出现，冲突时要按优先级保留
export function resolveExclusive(labels, exclusivePairs) {
  const set = new Set(labels);
  for (const [a, b] of exclusivePairs) {
    if (set.has(a) && set.has(b)) set.delete(b);
  }
  return [...set];
}

// 样本不均衡：少数类别的阈值要单独降，否则永远判不出来
export function perClassThreshold(base, support, { minSupport = 50 } = {}) {
  if (support >= minSupport) return base;
  // 样本越少阈值越低，但最低不低于基础值的一半
  const factor = 0.5 + 0.5 * (support / minSupport);
  return Math.max(base * 0.5, base * factor);
}
