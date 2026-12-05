
// 意图识别：置信度、兜底、多意图、上下文修正
export function decide(scores, { threshold = 0.6, fallback = 'unknown' } = {}) {
  const entries = Object.entries(scores ?? {}).filter(([, v]) => Number.isFinite(v));
  if (!entries.length) return { intent: fallback, confidence: 0, fallback: true };
  entries.sort((a, b) => b[1] - a[1]);
  const [top, score] = entries[0];
  const second = entries[1]?.[1] ?? 0;
  // 前两名太接近时不要硬判，交给澄清
  if (score < threshold) return { intent: fallback, confidence: score, fallback: true };
  if (score - second < 0.1) return { intent: top, confidence: score, ambiguous: entries.slice(0, 2).map(([k]) => k) };
  return { intent: top, confidence: score };
}

// 上下文：上一轮的意图会拉高这一轮的概率，但权重不能盖过本轮证据
export function bias(scores, prev, { weight = 0.2 } = {}) {
  const out = { ...scores };
  if (prev && out[prev] !== undefined) out[prev] = Math.min(1, out[prev] + weight);
  return out;
}

// 多意图：一句话里有两个动作时要都保留，按分数排序
export function multi(scores, { threshold = 0.5, max = 3 } = {}) {
  return Object.entries(scores ?? {})
    .filter(([, v]) => v >= threshold)
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([k, v]) => ({ intent: k, confidence: v }));
}

// 澄清：模糊时给用户选项，而不是猜一个
export function clarify(result, labels = {}) {
  if (!result.ambiguous) return null;
  return { text: '你是想', options: result.ambiguous.map((k) => ({ intent: k, label: labels[k] ?? k })) };
}
