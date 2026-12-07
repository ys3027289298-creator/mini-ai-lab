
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
    // 全量条目：分层记忆做相关性召回时需要自己打分
    all() { return [...items.values()]; },
    get size() { return items.size; },
  };
}

// ---------- 长期记忆 vs 会话记忆：按信息稳定程度分层 ----------
// 稳定的偏好/病史/过敏/地址进长期，跨会话保留；本次的临时诉求留在会话内，新会话清空。
// 注意：稳定事实即便在本次对话里才第一次说（如第 1 轮的过敏史），也判长期——
// 不能因为它出现在当前会话就只放会话层，否则开新会话又要用户重述。
const LONG_STABLE_RE = /(过敏|过敏史|病史|诊断|患有|慢性病|高血压|糖尿病|冠心病|哮喘|忌口|偏好|喜欢|偏爱|习惯|一直用|长期用|永久|我的地址|收货地址|我家地址|邮编|身份证|会员|口味|信仰|职业|我是.{0,8}人|常用药|既往)/;
const SESSION_TEMP_RE = /(这次|这单|本次|今天|今晚|现在|目前|临时|先帮我|我现在要|这一次|当前订单|刚刚那个|刚才那个|这会儿|先这样)/;

export function classifyStability(text, { hint } = {}) {
  if (hint === 'long' || hint === 'session') return hint; // 调用方显式指定优先
  const s = String(text ?? '');
  const isLong = LONG_STABLE_RE.test(s);
  const isTemp = SESSION_TEMP_RE.test(s);
  if (isLong) return 'long';          // 含稳定信号一律进长期（过敏史不会因为是这次说的就变临时）
  if (isTemp) return 'session';       // 只有临时信号的留在会话
  return 'session';                   // 无稳定信号默认会话，避免长期记忆膨胀
}

// 轻量词面相关分（中文二元组 + 数字/英文词），给分层记忆召回用，确定性无模型
function overlapScore(text, query) {
  const terms = (s) => {
    const set = new Set();
    for (const m of String(s).match(/\d+(?:\.\d+)?/g) ?? []) set.add(m);
    for (const m of String(s).match(/[A-Za-z]{2,}/g) ?? []) set.add(m.toLowerCase());
    for (const run of String(s).match(/[一-龥]+/g) ?? []) {
      const ch = [...run];
      for (let i = 0; i + 1 < ch.length; i++) set.add(ch[i] + ch[i + 1]);
    }
    return [...set];
  };
  const q = terms(query);
  if (!q.length) return 0;
  const d = new Set(terms(text));
  let hit = 0;
  for (const t of q) if (d.has(t) || String(text).includes(t)) hit++;
  return hit / q.length;
}

// 分层记忆：long 库跨会话常驻；每个 sessionId 一个独立会话库，endSession 即清
export function createTieredMemory({ now = () => Date.now(), longLimit = 1000, sessionLimit = 200 } = {}) {
  const long = createStore({ limit: longLimit, now });
  const sessions = new Map();
  const sessionStore = (sessionId) => {
    const key = String(sessionId ?? 'default');
    if (!sessions.has(key)) sessions.set(key, createStore({ limit: sessionLimit, now }));
    return sessions.get(key);
  };

  return {
    classify: classifyStability,
    // 写入：自动判层；也可用 scope:'long'|'session' 显式指定
    remember(text, { sessionId = 'default', scope, source, weight = 1 } = {}) {
      const resolved = classifyStability(text, { hint: scope });
      const target = resolved === 'long' ? long : sessionStore(sessionId);
      const r = target.write(text, { source: source ?? (resolved === 'long' ? 'long-term' : 'session'), weight });
      return { ...r, scope: resolved };
    },
    // 召回：长期 + 当前会话合并，按相关分排序；长期事实跨会话可命中
    recall(query, { sessionId = 'default', topK = 5, includeLong = true, includeSession = true } = {}) {
      const scored = [];
      const pushFrom = (store, scope) => {
        for (const it of store.all()) {
          const score = overlapScore(it.text, query);
          if (score <= 0) continue;
          scored.push({ ...it, scope, relevance: Math.round(score * 1000) / 1000 });
        }
      };
      if (includeLong) pushFrom(long, 'long');
      if (includeSession && sessions.has(String(sessionId ?? 'default'))) pushFrom(sessionStore(sessionId), 'session');
      return scored.sort((a, b) => (b.relevance - a.relevance) || (a.at - b.at)).slice(0, topK);
    },
    // 新会话开始：清掉该会话的临时记忆，长期记忆不动
    endSession(sessionId) {
      return sessions.delete(String(sessionId ?? 'default'));
    },
    // 直接访问底层库（测试/高级用法）
    long,
    session: sessionStore,
    get sessionCount() { return sessions.size; },
  };
}
