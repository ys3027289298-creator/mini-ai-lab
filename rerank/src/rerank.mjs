
// 重排：分数变换、阈值截断、多样性惩罚、稳定排序
export function sigmoid(x) { return 1 / (1 + Math.exp(-x)); }

// 模型分数转 0-1，便于和阈值比较
export function normalizeScores(items, key = 'score') {
  const vals = items.map((x) => x[key]);
  const min = Math.min(...vals), max = Math.max(...vals);
  const span = max - min;
  return items.map((x) => ({ ...x, norm: span === 0 ? 0.5 : (x[key] - min) / span }));
}

export function cutByThreshold(items, threshold, key = 'norm') {
  return items.filter((x) => (x[key] ?? 0) >= threshold);
}

// 多样性：同源过多时降权，避免一条来源刷屏
export function diversify(items, { penalty = 0.5, keyOf = (x) => x.source } = {}) {
  const seen = new Map();
  return items
    .map((x) => {
      const k = keyOf(x);
      const n = seen.get(k) ?? 0;
      seen.set(k, n + 1);
      return { ...x, score: (x.score ?? 0) * Math.pow(penalty, n) };
    })
    .sort((a, b) => b.score - a.score);
}

// 稳定排序：同分保持原顺序，避免结果抖动
export function stableSort(items, key = 'score') {
  return items
    .map((x, i) => ({ x, i }))
    .sort((a, b) => (b.x[key] ?? 0) - (a.x[key] ?? 0) || a.i - b.i)
    .map((e) => e.x);
}
