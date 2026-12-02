
// 语义缓存：近似命中、阈值、失效、成本节省
export function cosine(a, b) {
  if (!a?.length || !b?.length || a.length !== b.length) return null;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] ** 2; nb += b[i] ** 2; }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

export function createSemanticCache({ threshold = 0.95, maxEntries = 100, now = () => Date.now() } = {}) {
  const entries = [];
  let hits = 0, misses = 0;
  return {
    // 命中条件：相似度超过阈值。阈值低则命中多但可能答错
    lookup(vec) {
      let best = null;
      for (const e of entries) {
        const s = cosine(vec, e.vec);
        if (s !== null && s >= threshold && (!best || s > best.score)) best = { entry: e, score: s };
      }
      if (best) { hits++; best.entry.usedAt = now(); return { hit: true, value: best.entry.value, score: best.score }; }
      misses++;
      return { hit: false };
    },
    store(vec, value, key) {
      entries.push({ vec, value, key, at: now(), usedAt: now() });
      if (entries.length > maxEntries) {
        // 淘汰最久未用的
        entries.sort((a, b) => a.usedAt - b.usedAt);
        entries.shift();
      }
      return entries.length;
    },
    // 数据变了要按 key 失效
    invalidate(key) {
      const before = entries.length;
      for (let i = entries.length - 1; i >= 0; i--) if (entries[i].key === key) entries.splice(i, 1);
      return before - entries.length;
    },
    get stats() { return { size: entries.length, hits, misses, rate: hits + misses ? hits / (hits + misses) : 0 }; },
  };
}

// 节省的成本：命中次数乘单次调用成本
export function savedCost(hits, perCall) {
  if (hits < 0 || perCall < 0) return -1;
  return hits * perCall;
}

// ---- 语义缓存加固（阈值反解 / 答案可缓存性分类 / 多轮上下文入键 / 两种粒度对照）----
// 完整可复算实验：node cache/bench/cache-calibrate.mjs（证据写入 artifacts/cache-evaluation.json）
export * from './vectorize.mjs';
export * from './slots.mjs';
export * from './context.mjs';
export * from './policy.mjs';
export * from './calibrate.mjs';
export * from './sentence-cache.mjs';
export * from './entity-intent-cache.mjs';
export * from './evaluation.mjs';
