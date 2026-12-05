
// 长期记忆：写入去重、召回打分、衰减、容量淘汰
export function normalize(text) {
  return String(text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function createStore({ limit = 1000, now = () => Date.now() } = {}) {
  const items = new Map();
  return {
    // 同一条内容只存一次，重复出现算「被强化」
    write(text, { source = 'chat', weight = 1 } = {}) {
      const k = normalize(text);
      if (!k) return { ok: false, reason: 'empty' };
      const cur = items.get(k);
      if (cur) { cur.hits++; cur.at = now(); cur.weight += weight; return { ok: true, reinforced: true }; }
      if (items.size >= limit) this.evict();
      items.set(k, { key: k, text: String(text).trim(), source, weight, hits: 1, at: now() });
      return { ok: true, reinforced: false };
    },
    // 打分：命中次数、权重、新鲜度三者加权，衰减按半衰期算
    score(item, query, { halfLifeMs = 7 * 86400000, w = { hits: 1, weight: 1, fresh: 2 } } = {}) {
      const q = normalize(query);
      const rel = q && item.key.includes(q) ? 1 : q ? 0 : 0.5;
      if (q && !item.key.includes(q)) return 0;
      const age = Math.max(0, now() - item.at);
      const fresh = Math.pow(0.5, age / halfLifeMs);
      return rel * (w.hits * item.hits + w.weight * item.weight + w.fresh * fresh);
    },
    recall(query, topK = 5) {
      return [...items.values()]
        .map((it) => ({ it, s: this.score(it, query) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, topK)
        .map((x) => ({ ...x.it, score: x.s }));
    },
    // 淘汰：先清最久没被用到的，权重高的留久一点
    evict(n = 1) {
      const sorted = [...items.values()].sort((a, b) => (a.at * a.weight) - (b.at * b.weight));
      const out = sorted.slice(0, n).map((x) => x.key);
      for (const k of out) items.delete(k);
      return out;
    },
    get size() { return items.size; },
  };
}
