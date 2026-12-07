
// 情绪：分类、强度、混合、迁移
export function classify(score, { pos = 0.3, neg = -0.3 } = {}) {
  if (score >= pos) return "positive";
  if (score <= neg) return "negative";
  return "neutral";
}

// 强度：绝对值大小决定强烈程度，弱情绪不该触发强响应
export function intensity(score) {
  const a = Math.abs(score);
  if (a >= 0.8) return "high";
  if (a >= 0.4) return "medium";
  return "low";
}

// 混合：一段话里同时有正负，取绝对值大的那侧，相等时判中性
export function mixed(scores) {
  const sum = scores.reduce((a, b) => a + b, 0);
  return { score: sum, label: classify(sum) };
}

// 迁移：情绪从负到正的变化比绝对值更有意义，变化幅度由前后差值定出
export function shift(before, after) {
  const delta = after - before;
  return { delta, direction: delta > 0.2 ? "improving" : delta < -0.2 ? "worsening" : "stable" };
}
