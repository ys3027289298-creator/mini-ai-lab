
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

// 索引侧：入库时打上版本标记和生效时间，检索端只认这些字段
export function stampVersion(doc, version, meta = {}) {
  return { ...doc, version, ...meta };
}

function toTs(v) {
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'string') return Date.parse(v);
  return v;
}

// 候选集限定为当前生效版本。这一步必须发生在打分之前：
// 先全量召回再按版本过滤时，过滤发生在排序之后，旧版本的文档会挤掉新版本的文档。
export function byActiveVersion(docs, currentVersion, key = 'version') {
  if (currentVersion === undefined) return [];
  return docs.filter((d) => d?.[key] === currentVersion);
}

// 可用性按「政策生效时间」判定，不按「入库时间」：
// 文档先入库、还没生效时不可用；已经生效但还没入库的另算，见 pendingSync。
export function isAvailable(doc, now, { effectiveAt = 'effectiveAt', expiresAt = 'expiresAt' } = {}) {
  const t = toTs(now);
  if (t === undefined || Number.isNaN(t)) return false;
  const start = toTs(doc?.[effectiveAt]);
  if (start === undefined || Number.isNaN(start) || start > t) return false;
  const end = toTs(doc?.[expiresAt]);
  if (end !== undefined && !Number.isNaN(end) && end <= t) return false;
  return true;
}

// 已生效但不在索引里的文档，列为待同步。答案为空时补这里，
// 而不是放宽版本过滤把旧版本放回来。
export function pendingSync(docs, indexedIds, now, { currentVersion, versionKey = 'version', idKey = 'id' } = {}) {
  const indexed = new Set(indexedIds);
  return docs.filter((d) => {
    if (indexed.has(d?.[idKey])) return false;
    if (currentVersion !== undefined && d?.[versionKey] !== currentVersion) return false;
    return isAvailable(d, now);
  });
}

// 检索入口：先按版本和生效时间定候选集，再做打分和截断。
// scoreOf 只能拿到过滤后的候选，排序无论如何都发生在版本过滤之后。
export function recall(docs, { currentVersion, now, versionKey = 'version', indexedIds, scoreOf, limit } = {}) {
  let pool = byActiveVersion(docs, currentVersion, versionKey).filter((d) => isAvailable(d, now));
  if (indexedIds !== undefined) {
    const indexed = new Set(indexedIds);
    pool = pool.filter((d) => indexed.has(d.id));
  }
  if (typeof scoreOf === 'function') {
    pool.sort((a, b) => (scoreOf(b) - scoreOf(a)) || String(a.id).localeCompare(String(b.id)));
  }
  return limit === undefined ? pool : pool.slice(0, Math.max(0, limit));
}

// 召回里混入非当前生效版本的比例，应为 0
export function staleRatio(results, currentVersion, key = 'version') {
  if (!results?.length) return 0;
  return results.filter((r) => r?.[key] !== currentVersion).length / results.length;
}
