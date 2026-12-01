
// 向量化与相似度：余弦、归一化、批量检索、维度校验
export function normalize(vec) {
  const n = Math.sqrt(vec.reduce((a, x) => a + x * x, 0));
  if (n === 0) return vec.map(() => 0);
  return vec.map((x) => x / n);
}
export function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return null;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] ** 2; nb += b[i] ** 2; }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

// 批量 top-k：先算分再排序，k 超过候选数时截断
export function topK(query, items, k = 5) {
  if (!items?.length || k <= 0) return [];
  const scored = items.map((it) => ({ ...it, score: cosine(query, it.vec) ?? -1 }));
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, Math.min(k, scored.length));
}

// 维度一致性检查：混入不同维度的向量会让相似度无意义
export function checkDims(vectors) {
  const dims = new Set(vectors.map((v) => v.length));
  return { ok: dims.size <= 1, dims: [...dims] };
}
