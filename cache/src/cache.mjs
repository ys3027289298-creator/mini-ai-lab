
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
    // 传 key 时只在同键条目里找（用于按版本/业务键隔离的缓存）
    lookup(vec, { key } = {}) {
      let best = null;
      for (const e of entries) {
        if (key !== undefined && e.key !== key) continue;
        const s = cosine(vec, e.vec);
        if (s !== null && s >= threshold && (!best || s > best.score)) best = { entry: e, score: s };
      }
      if (best) { hits++; best.entry.usedAt = now(); return { hit: true, value: best.entry.value, score: best.score, key: best.entry.key }; }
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

// ---- 前缀缓存的版本失效：回滚只改配置不够，缓存里可能还是新版本的结果 ----

// 缓存键里是否包含版本号，决定失效范围：
// - 含版本号：换版本天然换键，旧结果不会被复用，失效范围仅限该版本
// - 不含版本号：回滚后仍命中新版本算出的缓存，必须按业务键主动失效
export function buildCacheKey(name, version, extra = '') {
  return `prompt:${name}:v${version}${extra ? `:${extra}` : ''}`;
}

export function keyIncludesVersion(key) {
  return /:v\d+(:|$)/.test(String(key));
}

// 版本变化时哪些键要失效：键内含版本号的无需处理（自然失配），否则全部失效
export function staleKeys(keys, { fromVersion, toVersion }) {
  if (fromVersion === toVersion) return [];
  return keys.filter((k) => !keyIncludesVersion(k));
}

// 版本化缓存包装：写的时候键里带版本号，回滚到旧版本查不到新版本的条目
export function createPromptCache({ inner } = {}) {
  const base = inner ?? createSemanticCache();
  const activeVersion = new Map();
  const writtenByVersion = new Map(); // 每个版本写入的条目数，回滚时报告失效量
  return {
    setVersion(name, version) { activeVersion.set(name, version); },
    versionOf(name) { return activeVersion.get(name); },
    get(name, vec, { extra = '' } = {}) {
      const v = activeVersion.get(name);
      if (v === undefined) return { hit: false, reason: 'no_version' };
      const key = buildCacheKey(name, v, extra);
      // 键里带版本号，直接下推过滤：别的版本写入的条目连候选都进不来
      return base.lookup(vec, { key });
    },
    put(name, vec, value, { extra = '' } = {}) {
      const v = activeVersion.get(name);
      if (v === undefined) return -1;
      const size = base.store(vec, value, buildCacheKey(name, v, extra));
      writtenByVersion.set(v, (writtenByVersion.get(v) ?? 0) + 1);
      return size;
    },
    // 回滚：切版本即失效——新版本写入的条目键不同，不会再被读到
    rollback(name, toVersion) {
      const from = activeVersion.get(name);
      activeVersion.set(name, toVersion);
      const invalidated = from === undefined || from === toVersion ? 0 : (writtenByVersion.get(from) ?? 0);
      return { from, to: toVersion, invalidated };
    },
    stats: base.stats,
  };
}
