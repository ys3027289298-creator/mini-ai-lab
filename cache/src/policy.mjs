
// 缓存策略层：
// 1) 按「答案是否依赖实时数据」分类：只有纯知识类进入全局语义缓存；
//    实时数据类（库存/价格/订单状态）默认走实时调用，若要缓存只能用
//    「含依赖变量取值」的键 + 短 TTL + 变更失效；用户私有数据按 userId 硬隔离。
// 2) 结构化缓存键：粒度|租户|用户|泳道|意图|实体|上下文指纹|变量取值，全部确定性序列化。
import { normalizeText } from './vectorize.mjs';
import { extractSlots } from './slots.mjs';

export const ANSWER_KIND = {
  PURE_KNOWLEDGE: 'pure_knowledge', // 政策/流程/定义等稳定知识：可进语义缓存
  REALTIME: 'realtime', // 库存/价格/行情等随变数据：不进语义缓存（或变量键快照）
  USER_SCOPED: 'user_scoped', // 订单/账户等用户私有：按用户隔离；若同时实时则走实时
};

// 实时数据信号（答案文本或问题槽位命中即视为依赖会变的数据）
const REALTIME_INTENTS = new Set(['price', 'stock', 'order_status']);
const REALTIME_TEXT = [/库存/, /有货/, /现货/, /缺货/, /价格/, /多少钱/, /价钱/, /售价/, /金价/, /行情/, /余额/, /到哪了/, /物流状态/, /订单状态/];
const USER_SCOPED_TEXT = [/我的订单/, /我的账号/, /我的账户/, /我的物流/, /我买的/, /我订的/, /本人/];

// 分类：显式 label 优先（数据集/答案元数据带 ground truth），否则用规则推断
export function classifyAnswer(input = {}) {
  const { text = '', kind, dependsOn = [], user } = input;
  const norm = normalizeText(text);
  const slots = extractSlots(text);

  if (kind && Object.values(ANSWER_KIND).includes(kind)) {
    return { kind, inferred: false, intents: slots.intent, dependsOn: [...dependsOn], user: user ?? null };
  }

  const isRealtime = REALTIME_INTENTS.has(slots.intent) || REALTIME_TEXT.some((re) => re.test(norm)) || dependsOn.length > 0;
  const isUserScoped = USER_SCOPED_TEXT.some((re) => re.test(norm)) || user !== undefined && user !== null;

  // 用户私有且依赖实时状态（订单/物流）最敏感：归 user_scoped（策略上走实时+用户隔离）
  if (isUserScoped && (isRealtime || slots.intent === 'order' || slots.intent === 'order_status')) {
    return { kind: ANSWER_KIND.USER_SCOPED, inferred: true, intents: slots.intent, dependsOn: [...new Set([...dependsOn, 'order'])], user: user ?? null };
  }
  if (isRealtime) {
    return { kind: ANSWER_KIND.REALTIME, inferred: true, intents: slots.intent, dependsOn: [...dependsOn], user: user ?? null };
  }
  if (isUserScoped) {
    return { kind: ANSWER_KIND.USER_SCOPED, inferred: true, intents: slots.intent, dependsOn: [...dependsOn], user: user ?? null };
  }
  return { kind: ANSWER_KIND.PURE_KNOWLEDGE, inferred: true, intents: slots.intent, dependsOn: [], user: user ?? null };
}

// 分类 → 缓存决策。mode:
//   semantic      全局/命名空间语义缓存（纯知识）
//   scoped-semantic 仅在 userId 命名空间内复用（稳定的用户私有知识）
//   live          不缓存，每次走实时数据源（实时/交易类默认）
//   variable-key  允许短 TTL 快照，但键必须含依赖变量取值
export function cacheDecision(classification, { allowVariableSnapshot = false, variableTtlMs = 30_000 } = {}) {
  const k = typeof classification === 'string' ? classifyAnswer({ kind: classification }) : classification;
  switch (k.kind) {
    case ANSWER_KIND.PURE_KNOWLEDGE:
      return { cacheable: true, mode: 'semantic', namespace: 'global', ttlMs: null, reason: 'stable-knowledge' };
    case ANSWER_KIND.USER_SCOPED:
      if (k.dependsOn.length > 0 || ['order', 'order_status'].includes(k.intents)) {
        return allowVariableSnapshot
          ? { cacheable: true, mode: 'variable-key', namespace: `user:${k.user ?? 'unknown'}`, ttlMs: variableTtlMs, reason: 'user-scoped-realtime' }
          : { cacheable: false, mode: 'live', namespace: `user:${k.user ?? 'unknown'}`, ttlMs: 0, reason: 'user-scoped-realtime-not-semantic' };
      }
      return { cacheable: true, mode: 'scoped-semantic', namespace: `user:${k.user ?? 'unknown'}`, ttlMs: null, reason: 'user-scoped-stable' };
    case ANSWER_KIND.REALTIME:
    default:
      return allowVariableSnapshot
        ? { cacheable: true, mode: 'variable-key', namespace: 'global', ttlMs: variableTtlMs, reason: 'realtime-var-key' }
        : { cacheable: false, mode: 'live', namespace: 'global', ttlMs: 0, reason: 'realtime-not-semantic' };
  }
}

function sortedEntries(obj) {
  return Object.entries(obj ?? {})
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v, Object.keys(v).sort()) : String(v)])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

// 结构化缓存键（确定性）。vars 为依赖变量的当前取值，如 { stock: 12 } / { price: 5999 }
export function buildCacheKey(parts = {}) {
  const {
    granularity = 'semantic', // semantic | entity-intent | variable
    tenant = 'default',
    user = '*', // '*' 表示全局共享；具体用户必须带 id（数据泄漏硬隔离）
    lane = 'knowledge', // knowledge | service | transaction
    intent = 'unknown',
    entities = [],
    ctxFp = 'solo',
    vars = {},
  } = parts;
  const ent = [...new Set(entities)].sort().join('+') || '-';
  const varPart = sortedEntries(vars)
    .map(([k, v]) => `${k}=${v}`)
    .join(',') || '-';
  return [granularity, tenant, `u:${user}`, lane, `i:${intent}`, `e:${ent}`, `c:${ctxFp}`, `v:${varPart}`].join('|');
}

// 变量键缓存：实时数据的短 TTL 快照。键内含依赖变量取值；
// 数据变化 → depValues 变化 → 天然换键；另支持按依赖名前缀主动失效。
export function createVariableKeyCache({ now = () => Date.now(), ttlMs = 30_000 } = {}) {
  const entries = new Map(); // key -> { value, depSig, expiresAt, at }
  let hits = 0;
  let misses = 0;

  const depSigOf = (depValues) => sortedEntries(depValues).map(([k, v]) => `${k}=${v}`).join('&');

  return {
    // 用 baseKey + 当前依赖取值构造实际键；depValues 不同则键不同
    keyFor(baseKey, depValues) {
      return `${baseKey}#vars(${depSigOf(depValues) || 'none'})`;
    },
    get(baseKey, depValues) {
      const key = this.keyFor(baseKey, depValues);
      const e = entries.get(key);
      if (!e) { misses++; return { hit: false }; }
      if (e.expiresAt !== null && e.expiresAt <= now()) {
        entries.delete(key); misses++; return { hit: false, expired: true };
      }
      hits++;
      return { hit: true, value: e.value, key, ttlRemainingMs: e.expiresAt === null ? null : e.expiresAt - now() };
    },
    set(baseKey, depValues, value, { ttl = ttlMs } = {}) {
      const key = this.keyFor(baseKey, depValues);
      entries.set(key, { value, depSig: depSigOf(depValues), at: now(), expiresAt: ttl === null ? null : now() + ttl });
      return key;
    },
    // 数据变更主动失效：清掉某 baseKey 下所有变量取值快照（或按依赖子串）
    invalidate(baseKey) {
      let n = 0;
      for (const key of [...entries.keys()]) {
        if (key.startsWith(`${baseKey}#`)) { entries.delete(key); n++; }
      }
      return n;
    },
    sweep() {
      const t = now();
      let n = 0;
      for (const [key, e] of entries) if (e.expiresAt !== null && e.expiresAt <= t) { entries.delete(key); n++; }
      return n;
    },
    get stats() { return { size: entries.size, hits, misses, rate: hits + misses ? hits / (hits + misses) : 0 }; },
  };
}
