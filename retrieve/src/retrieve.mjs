
// 多路召回：并行各路、分数融合、去重、兜底
export function rrf(lists, k = 60) {
  const score = new Map();
  for (const list of lists) {
    list.forEach((id, rank) => {
      score.set(id, (score.get(id) ?? 0) + 1 / (k + rank + 1));
    });
  }
  return [...score.entries()].map(([id, s]) => ({ id, score: s })).sort((a, b) => b.score - a.score);
}

// 归一化后按权重加和，两种融合给不同侧重
export function weighted(lists, weights) {
  const norm = lists.map((l) => {
    const max = Math.max(...l.map((x) => x.score ?? 0), 1e-9);
    return l.map((x) => ({ ...x, n: (x.score ?? 0) / max }));
  });
  const out = new Map();
  norm.forEach((list, i) => {
    const w = weights[i] ?? 1;
    for (const x of list) {
      const e = out.get(x.id) ?? { id: x.id, score: 0 };
      e.score += x.n * w;
      out.set(x.id, e);
    }
  });
  return [...out.values()].sort((a, b) => b.score - a.score);
}

export function dedupe(items, keyOf = (x) => x.id) {
  const seen = new Set();
  return items.filter((x) => {
    const k = keyOf(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// 召回为空时的兜底：返回最近的静态内容，避免空回答
export function withFallback(results, fallback) {
  return results?.length ? results : fallback;
}
