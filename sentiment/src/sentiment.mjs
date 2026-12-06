
// 情感：极性打分、否定翻转、程度副词、多句聚合
export function score(tokens, lexicon) {
  let total = 0;
  let negate = false;
  for (const t of tokens) {
    const w = String(t).toLowerCase();
    if (["not", "no", "never", "不", "没", "无"].includes(w)) { negate = !negate; continue; }
    const v = lexicon[w];
    if (v === undefined) continue;
    // 否定词翻转极性的方向，而不是把分数变成零
    total += negate ? -v : v;
    negate = false;
  }
  return total;
}

// 程度：前置的程度副词放大或缩小，幅度由词表定
export function applyIntensity(tokens, lexicon, intensity) {
  let out = 0;
  let factor = 1;
  for (const t of tokens) {
    const w = String(t).toLowerCase();
    if (intensity[w] !== undefined) { factor = intensity[w]; continue; }
    if (lexicon[w] !== undefined) { out += lexicon[w] * factor; factor = 1; }
  }
  return out;
}

// 判定：阈值要有正负两档，中间是中性，不给出强结论
export function label(total, { pos = 2, neg = -2 } = {}) {
  if (total >= pos) return "positive";
  if (total <= neg) return "negative";
  return "neutral";
}

// 聚合：一段话里的句子各自打分，按句数平均而不是求和
export function aggregate(scores) {
  if (!scores.length) return { mean: 0, label: "neutral" };
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
  return { mean, label: label(mean) };
}
