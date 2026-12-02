
// 「实体 + 意图」抽取：确定性规则/词典，无模型、无随机。
// 同时服务于两种粒度对照（entity-intent 缓存）与多轮指代消解（context.mjs）。
import { CONCEPT_LEXICON, ENTITY_LEXICON, normalizeText } from './vectorize.mjs';

// 意图优先级：越具体/越容易混淆的规则越靠前。
// 例：「退货的运费谁出」同时命中 return 与 freight，应判 freight 而非 return_policy。
export const INTENT_PRIORITY = [
  ['order_status', ['c:order_status']],
  ['freight', ['c:freight']],
  ['reset_password', ['c:reset_password']],
  ['invoice', ['c:invoice']],
  ['warranty', ['c:warranty']],
  ['refund', ['c:refund']],
  ['return_flow', ['c:return_flow']],
  ['return_policy', ['c:return_policy']],
  ['coupon_expire', ['c:coupon_expire']],
  ['coupon_use', ['c:coupon_use']],
  ['coupon', ['c:coupon']],
  // 履约时效信号（当天发/发货）优先于现货库存：「现货下单当天发吗」问的是发货时效
  ['shipping', ['c:shipping']],
  ['stock', ['c:stock']],
  ['price', ['c:price']],
  ['order', ['c:order']],
  ['account', ['c:account']],
  // 只有裸「退货/退换」信号时归到退货大类（具体政策/流程已在前面优先命中）
  ['return', ['c:return']],
];

// 规范实体 → 可读标签（上下文摘要里用，保证向量器能再次命中规范实体特征）
export const ENTITY_LABELS = {
  '@p:iphone15': 'iPhone 15',
  '@p:iphone16': 'iPhone 16',
  '@p:macbookair13': 'MacBook Air 13',
  '@p:macbookpro14': 'MacBook Pro 14',
  '@m:gold': '黄金',
};

export function extractEntities(text) {
  const norm = normalizeText(text);
  const found = new Map(); // canonical -> { type, canonical, raw }
  for (const ent of ENTITY_LEXICON) {
    for (const re of ent.patterns) {
      const m = re.exec(norm);
      if (m) {
        found.set(ent.feature, {
          type: ent.feature.startsWith('@p:') ? 'product' : 'market',
          canonical: ent.feature,
          label: ENTITY_LABELS[ent.feature] ?? ent.feature,
          raw: m[0],
        });
        break;
      }
    }
  }
  const orderRe = /(?:ord|订单)\s?-?\s?(\d{3,})/g;
  let m;
  while ((m = orderRe.exec(norm)) !== null) {
    const canonical = `@o:ORD-${m[1]}`;
    found.set(canonical, { type: 'order', canonical, label: `订单 ORD-${m[1]}`, raw: m[0] });
  }
  return [...found.values()];
}

export function matchedConcepts(text) {
  const norm = normalizeText(text);
  const hit = [];
  for (const lex of CONCEPT_LEXICON) {
    if (lex.patterns.some((re) => re.test(norm))) hit.push(lex.feature);
  }
  return hit;
}

export function intentFromConcepts(concepts) {
  const set = new Set(concepts);
  for (const [intent, needs] of INTENT_PRIORITY) {
    if (needs.some((c) => set.has(c))) return intent;
  }
  return 'other';
}

// 抽取一整句的槽位
export function extractSlots(text) {
  const concepts = matchedConcepts(text);
  const entities = extractEntities(text);
  return { text: normalizeText(text), intent: intentFromConcepts(concepts), concepts, entities };
}

// 槽位是否覆盖了「可缓存的结构化信息」：有明确意图；价格/库存/订单类还要求至少一个实体
// （泛化的发货时效/保修/政策等知识问答不要求实体）
export function slotsCovered(slots, { requireEntityFor = ['price', 'stock', 'order_status', 'order'] } = {}) {
  if (!slots || slots.intent === 'other') return false;
  if (requireEntityFor.includes(slots.intent) && slots.entities.length === 0) return false;
  return true;
}

// 稳定排序的实体 canonical 列表（进 key）
export function entityKeyPart(entities) {
  return [...new Set((entities ?? []).map((e) => (typeof e === 'string' ? e : e.canonical)))].sort();
}
