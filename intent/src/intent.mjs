
// 意图识别：置信度、兜底、多意图、上下文修正
// 三个关键参数：
//   1. 歧义判定阈值（前两名分差）——由误判代价定，代价高的意图对带宽
//   2. 各意图独立阈值——由该意图的样本量与历史准确率定
//   3. 上下文偏置开关——只在话题延续时加偏置

// 排序确定性：分数相同按名字字典序，重放同一批输入结果一致
function sortedEntries(scores) {
  return Object.entries(scores ?? {})
    .filter(([, v]) => Number.isFinite(v))
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

// 误判代价：costs['a->b'] 表示把 a 误判成 b 的代价，归一化到 [0,1]
// 例如退款误判成查订单代价 1，查订单误判成查物流代价 0.2
export function pairCost(a, b, costs = {}) {
  return Math.max(costs[`${a}->${b}`] ?? 0, costs[`${b}->${a}`] ?? 0);
}

// 歧义带宽：基础带宽乘以 (1 + 该意图对的误判代价)
// 退款/查订单这种高代价对，分差要拉得更开才敢硬判
export function marginFor(a, b, { baseMargin = 0.1, costs = {} } = {}) {
  return baseMargin * (1 + pairCost(a, b, costs));
}

// 各意图独立阈值：样本越少、历史准确率越低，阈值越高（宁兜底勿硬判）
// stats: { intent: { samples, accuracy } }
export function learnThresholds(stats, { base = 0.6, minSamples = 200, cap = 0.95 } = {}) {
  const out = {};
  for (const [intent, s] of Object.entries(stats ?? {})) {
    const sampleGap = 1 - Math.min(1, (s?.samples ?? 0) / minSamples);
    const accGap = 1 - Math.min(1, Math.max(0, s?.accuracy ?? 1));
    out[intent] = Math.min(cap, base * (1 + 0.3 * sampleGap + 0.3 * accGap));
  }
  return out;
}

export function decide(scores, {
  threshold = 0.6,
  thresholds = {},   // 各意图独立阈值，缺省回退到 threshold
  baseMargin = 0.1,
  costs = {},        // 误判代价表
  fallback = 'unknown',
} = {}) {
  const entries = sortedEntries(scores);
  if (!entries.length) return { intent: fallback, confidence: 0, fallback: true };
  const [top, score] = entries[0];
  const second = entries[1]?.[1] ?? 0;
  const secondIntent = entries[1]?.[0];
  // 低于该意图自己的阈值时兜底
  const t = thresholds[top] ?? threshold;
  if (score < t) return { intent: fallback, confidence: score, fallback: true };
  // 前两名太接近时不要硬判，交给澄清；带宽按这对意图的误判代价缩放
  if (secondIntent !== undefined && score - second < marginFor(top, secondIntent, { baseMargin, costs })) {
    return { intent: top, confidence: score, ambiguous: entries.slice(0, 2).map(([k]) => k) };
  }
  return { intent: top, confidence: score };
}

// 话题是否延续：用前后两轮文本的重合度判断（Jaccard）
// 中文没有空格分词，对连续中日韩字符取二元字组，其余按词切
// 上一轮查订单、这一轮说退款是话题切换，不该给上一轮意图加偏置
export function topicContinues(prevText, text, { threshold = 0.05 } = {}) {
  if (!prevText || !text) return false;
  const tokens = (s) => {
    const out = new Set();
    for (const m of String(s).toLowerCase().matchAll(/[一-鿿]+|[\p{L}\p{N}]+/gu)) {
      const w = m[0];
      if (/^[一-鿿]/.test(w) && w.length > 1) {
        for (let i = 0; i < w.length - 1; i += 1) out.add(w.slice(i, i + 2));
      } else {
        out.add(w);
      }
    }
    return out;
  };
  const a = tokens(prevText);
  const b = tokens(text);
  if (!a.size || !b.size) return false;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter += 1;
  return inter / (a.size + b.size - inter) >= threshold;
}

// 上下文：上一轮的意图会拉高这一轮的概率，但只在话题延续时加；
// 话题切换时加偏置会把结果拉偏（上一轮查订单 → 这一轮退款被判成查订单）
export function bias(scores, prev, { weight = 0.2, continues = true } = {}) {
  const out = { ...scores };
  if (continues && prev && out[prev] !== undefined) out[prev] = Math.min(1, out[prev] + weight);
  return out;
}

// 多意图：一句话里有两个动作时要都保留，按分数排序
export function multi(scores, { threshold = 0.5, max = 3 } = {}) {
  return sortedEntries(scores)
    .filter(([, v]) => v >= threshold)
    .slice(0, max)
    .map(([k, v]) => ({ intent: k, confidence: v }));
}

// 澄清：模糊时给用户选项，而不是猜一个
export function clarify(result, labels = {}) {
  if (!result.ambiguous) return null;
  return { text: '你是想', options: result.ambiguous.map((k) => ({ intent: k, label: labels[k] ?? k })) };
}
