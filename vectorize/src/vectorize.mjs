
// 向量化：分词、词频、归一化、相似度
export function tokens(text) {
  return String(text).toLowerCase().split(/[^a-z0-9\u4e00-\u9fa5]+/).filter(Boolean);
}

// 词频：次数除以总数，这个量相加等于一
export function tf(text) {
  const t = tokens(text);
  const map = new Map();
  for (const x of t) map.set(x, (map.get(x) ?? 0) + 1);
  const out = {};
  for (const [k, v] of map) out[k] = v / t.length;
  return out;
}

// 余弦：点积除以两个模长之积，值在零到一之间
export function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (const k in a) { dot += a[k] * (b[k] ?? 0); na += a[k] ** 2; }
  for (const k in b) nb += b[k] ** 2;
  if (!na || !nb) return { value: 0 };
  return { value: Math.round((dot / Math.sqrt(na * nb)) * 10000) / 10000 };
}

// 截断：维度上限由存储成本定出，超出的按权重砍
export function trim(vec, max) {
  const keys = Object.keys(vec).sort((a, b) => vec[b] - vec[a]);
  const out = {};
  for (const k of keys.slice(0, max)) out[k] = vec[k];
  return out;
}
