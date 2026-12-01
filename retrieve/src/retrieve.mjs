
// 多路召回：并行各路、分数融合、去重、兜底
//
// 融合排序的同分 tie-break 用稳定 id（分数降序 → id 升序），
// 不依赖 Map 插入顺序——各路并发完成、传入列表顺序不固定时，融合结果仍确定。

function compareId(a, b) {
  if (a === undefined || a === null) return 1;
  if (b === undefined || b === null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = String(a), sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function byScoreThenId(a, b) {
  return (b.score ?? 0) - (a.score ?? 0) || compareId(a.id, b.id);
}

export function rrf(lists, k = 60) {
  const score = new Map();
  for (const list of lists) {
    list.forEach((id, rank) => {
      score.set(id, (score.get(id) ?? 0) + 1 / (k + rank + 1));
    });
  }
  return [...score.entries()].map(([id, s]) => ({ id, score: s })).sort(byScoreThenId);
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
  return [...out.values()].sort(byScoreThenId);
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
