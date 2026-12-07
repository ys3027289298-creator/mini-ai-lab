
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

// 会话级摘要缓存：键是会话编号，过期时间跟着会话走（TTL 由会话生命周期定）。
// 与语义缓存不同：这里不做相似度匹配，同一会话的摘要直接复用，避免每轮重新压缩。
// coversUpTo 记录摘要覆盖到的最大轮次：会话有新轮次后覆盖范围落后就重算并覆盖。
export function createSessionCache({ ttlMs = 30 * 60 * 1000, now = () => Date.now() } = {}) {
  const entries = new Map(); // sessionId -> { value, at, expiresAt, coversUpTo }
  return {
    get(sessionId) {
      const e = entries.get(sessionId);
      if (!e) return { hit: false };
      if (now() >= e.expiresAt) {
        entries.delete(sessionId);
        return { hit: false, expired: true };
      }
      return { hit: true, value: e.value, entry: e };
    },
    set(sessionId, value, { ttlMs: ttl = ttlMs, coversUpTo = null } = {}) {
      const at = now();
      const entry = { value, at, expiresAt: at + ttl, coversUpTo };
      entries.set(sessionId, entry);
      return entry;
    },
    // 会话还活跃就续期，过期时间始终跟着会话走
    touch(sessionId, { ttlMs: ttl = ttlMs } = {}) {
      const e = entries.get(sessionId);
      if (!e) return false;
      e.at = now();
      e.expiresAt = now() + ttl;
      return true;
    },
    delete(sessionId) {
      return entries.delete(sessionId);
    },
    // 清掉所有已过期会话，返回清理条数
    sweep() {
      const t = now();
      let n = 0;
      for (const [k, e] of entries) {
        if (t >= e.expiresAt) { entries.delete(k); n++; }
      }
      return n;
    },
    get size() { return entries.size; },
  };
}
