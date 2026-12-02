
// 粒度对照 B：按「问题里的实体 + 意图」缓存。
// 先抽取 {intent, entities}，再用规范化槽位组成确定性键做精确匹配。
// 同义改写/语序变化只要槽位相同就命中（命中率高且稳定）；
// 实体或意图不同 → 键不同，天然不会把「iPhone15 价格」命中到「iPhone16 价格」。
// 代价：需要词典/抽取/归一/消歧，实现与维护复杂度更高；抽取覆盖不到的长尾只能 miss。
import { extractSlots, slotsCovered, entityKeyPart } from './slots.mjs';
import { resolveContext } from './context.mjs';
import { buildCacheKey } from './policy.mjs';

export function entityIntentKey({ intent, entities, user = '*', ctxFp = 'solo', lane = 'knowledge' }) {
  return buildCacheKey({
    granularity: 'entity-intent',
    user,
    lane,
    intent,
    entities: entityKeyPart(entities),
    ctxFp,
  });
}

export function createEntityIntentCache({ now = () => Date.now() } = {}) {
  const byKey = new Map(); // key -> entry
  let hits = 0;
  let misses = 0;
  let extractionMisses = 0;

  return {
    granularity: 'entity-intent',
    size: () => byKey.size,
    // 入库：从规范问法抽取槽位（也可直接传 slots）
    store({ text, value, answerId = null, groupId = null, user = '*', slots = null, context = null, lane = 'knowledge' }) {
      const s = slots ?? extractSlots(text);
      const ctxFp = context?.ctxFp ?? 'solo';
      // 多轮入库时把上下文消解出的实体并入槽位
      const entities = context?.resolvedEntities?.length
        ? [...s.entities, ...context.resolvedEntities.map((c) => ({ canonical: c }))]
        : s.entities;
      const key = entityIntentKey({ intent: s.intent, entities, user, ctxFp, lane });
      byKey.set(key, { key, text: String(text), value, answerId, groupId, user, intent: s.intent, entities: entityKeyPart(entities), at: now(), usedAt: now() });
      return key;
    },
    // 查询：返回命中或 miss（reason=extraction_miss 表示槽位抽不出来，不计入键匹配）
    lookup({ text, user = '*', history = [], useContext = false, lane = 'knowledge' } = {}) {
      const s = extractSlots(text);
      const ctx = useContext ? resolveContext(history, text) : null;
      const entities = ctx?.resolvedEntities?.length
        ? [...s.entities, ...ctx.resolvedEntities.map((c) => ({ canonical: c }))]
        : s.entities;
      // 当前句意图为 other 时，允许用上一轮意图兜底（多轮省略句）
      let intent = s.intent;
      if (intent === 'other' && ctx?.lastTurns.length) {
        intent = extractSlots(ctx.lastTurns[ctx.lastTurns.length - 1]).intent;
      }
      if (!slotsCovered({ intent, entities })) {
        extractionMisses++;
        misses++;
        return { hit: false, reason: 'extraction_miss', slots: { intent, entities: entityKeyPart(entities) }, ctxFp: ctx?.ctxFp ?? 'solo' };
      }
      const key = entityIntentKey({ intent, entities, user, ctxFp: ctx?.ctxFp ?? 'solo', lane });
      const e = byKey.get(key);
      if (e) {
        hits++;
        e.usedAt = now();
        return { hit: true, value: e.value, answerId: e.answerId, groupId: e.groupId, key, matchedText: e.text, slots: { intent, entities: e.entities }, ctxFp: ctx?.ctxFp ?? 'solo' };
      }
      misses++;
      return { hit: false, reason: 'no_key', key, slots: { intent, entities: entityKeyPart(entities) }, ctxFp: ctx?.ctxFp ?? 'solo' };
    },
    get stats() {
      return { size: byKey.size, hits, misses, extractionMisses, rate: hits + misses ? hits / (hits + misses) : 0 };
    },
  };
}
