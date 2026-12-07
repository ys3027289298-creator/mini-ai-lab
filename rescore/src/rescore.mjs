
// 重排：打分、合并、截断、稳定排序
export function score(hit, weights) {
  return Object.entries(weights).reduce((a, [k, w]) => a + (hit[k] ?? 0) * w, 0);
}

// 合并：两路召回的分数要归一之后再合并，否则一路量纲大就全占
export function normalize(list) {
  const max = Math.max(...list.map((x) => x.score), 0);
  if (!max) return list.map((x) => ({ ...x, score: 0 }));
  return list.map((x) => ({ ...x, score: x.score / max }));
}

export function merge(a, b) {
  const map = new Map();
  for (const x of [...normalize(a), ...normalize(b)]) {
    const cur = map.get(x.id);
    map.set(x.id, cur ? { id: x.id, score: Math.max(cur.score, x.score) } : x);
  }
  return [...map.values()];
}

// 稳定：同分时按原顺序，不能因为排序实现而变化
export function top(list, n) {
  return [...list].map((x, i) => ({ ...x, i }))
    .sort((x, y) => (y.score - x.score) || (x.i - y.i))
    .slice(0, n)
    .map(({ i, ...rest }) => rest);
}
