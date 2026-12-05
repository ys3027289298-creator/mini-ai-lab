
// 语义缓存：近似命中、阈值、失效、成本节省
// 注意：同一输入走不同模型答案不同，缓存必须带模型标识，否则小模型结果会被本该走大模型的请求命中
export function cosine(a, b) {
  if (!a?.length || !b?.length || a.length !== b.length) return null;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] ** 2; nb += b[i] ** 2; }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

// 缓存键组成：输入指纹 + 模型标识（+ 可选命名空间），缺模型时退到 default 空间，避免串号
export function cacheKey(inputKey, model, namespace = '') {
  return `${namespace ? `${namespace}::` : ''}${model ?? 'default'}::${inputKey}`;
}

export function createSemanticCache({ threshold = 0.95, maxEntries = 100, now = () => Date.now() } = {}) {
  const entries = [];
  let hits = 0, misses = 0;
  return {
    // 命中条件：相似度超过阈值且模型标识一致。阈值低则命中多但可能答错
    lookup(vec, model) {
      const scope = model ?? 'default';
      let best = null;
      for (const e of entries) {
        if (e.model !== scope) continue;
        const s = cosine(vec, e.vec);
        if (s !== null && s >= threshold && (!best || s > best.score)) best = { entry: e, score: s };
      }
      if (best) { hits++; best.entry.usedAt = now(); return { hit: true, value: best.entry.value, score: best.score, model: best.entry.model }; }
      misses++;
      return { hit: false };
    },
    store(vec, value, key, model) {
      entries.push({ vec, value, key, model: model ?? 'default', at: now(), usedAt: now() });
      if (entries.length > maxEntries) {
        // 淘汰最久未用的
        entries.sort((a, b) => a.usedAt - b.usedAt);
        entries.shift();
      }
      return entries.length;
    },
    // 数据变了要按 key 失效；给了模型标识只清该模型空间，否则清所有同名 key
    invalidate(key, model) {
      const before = entries.length;
      for (let i = entries.length - 1; i >= 0; i--) {
        if (entries[i].key !== key) continue;
        if (model === undefined || entries[i].model === model) entries.splice(i, 1);
      }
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
