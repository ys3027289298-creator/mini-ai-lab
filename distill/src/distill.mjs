
// 蒸馏与压缩：温度 softmax、置信度筛选、教师学生一致率
export function softmax(logits, temperature = 1) {
  if (!logits?.length || temperature <= 0) return [];
  const scaled = logits.map((x) => x / temperature);
  const max = Math.max(...scaled);
  const exps = scaled.map((x) => Math.exp(x - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((e) => e / sum);
}

// 置信度：最大概率，低置信样本不宜用来蒸馏
export function confidence(probs) {
  if (!probs?.length) return 0;
  return Math.max(...probs);
}

// 筛选：只保留教师确信的样本，阈值由目标一致率定出
export function filterByConfidence(items, { threshold = 0.9, keyOf = (x) => x.probs } = {}) {
  const kept = items.filter((x) => confidence(keyOf(x)) >= threshold);
  return { kept, dropped: items.length - kept.length, ratio: items.length ? kept.length / items.length : 0 };
}

// 一致率：学生与教师取同一答案的比例
export function agreement(pairs) {
  if (!pairs?.length) return 0;
  const same = pairs.filter((p) => p.student === p.teacher).length;
  return same / pairs.length;
}

// 温度选择：高温让分布更平、学生学到的信息更多，但也更嘈杂
export function pickTemperature(candidates, evaluate) {
  let best = null;
  for (const t of candidates) {
    const s = evaluate(t);
    if (!best || s > best.score) best = { t, score: s };
  }
  return best;
}
