
// 声纹注册：每人一段参考声纹，用质心向量代表
export function enroll(speaker, embeddings) {
  const list = embeddings ?? [];
  const dim = list[0]?.length ?? 0;
  const centroid = Array.from({ length: dim }, (_, i) =>
    list.reduce((a, v) => a + (v[i] ?? 0), 0) / Math.max(1, list.length));
  return { speaker, centroid, samples: list.length };
}

// 余弦相似度：声纹比对的依据，越接近 1 越是同一个人
export function similarity(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
    na += (a[i] ?? 0) ** 2;
    nb += (b[i] ?? 0) ** 2;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

// 归属：取相似度最高且过阈值的说话人，都不过就标未知，不能硬派
export function assign(embedding, profiles, { threshold = 0.7 } = {}) {
  const scored = (profiles ?? []).map((p) => ({ speaker: p.speaker, score: similarity(embedding, p.centroid) }));
  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  return { speaker: best && best.score >= threshold ? best.speaker : 'unknown', score: best?.score ?? 0, candidates: scored };
}

// 重叠说话：两人时间区间相交超过容忍值即为同时说话，识别不能只出一条
export function overlap(utterances, { toleranceMs = 100 } = {}) {
  const out = [];
  for (let i = 0; i < utterances.length; i++) {
    for (let j = i + 1; j < utterances.length; j++) {
      const a = utterances[i], b = utterances[j];
      const ov = Math.min(a.end, b.end) - Math.max(a.start, b.start);
      if (ov > toleranceMs && a.speaker !== b.speaker) out.push({ a: a.speaker, b: b.speaker, ms: ov });
    }
  }
  return out;
}

// 给每条话挂上说话人标记，按时间轴排序输出
export function tag(utterances, profiles, opts) {
  return utterances
    .map((u) => ({ ...u, ...assign(u.embedding, profiles, opts) }))
    .sort((a, b) => a.start - b.start);
}
