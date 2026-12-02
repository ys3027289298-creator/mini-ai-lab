
// 确定性中文友好向量化：语义缓存的「问题向量」来源。
// 约束：不依赖模型服务、不使用随机数/时钟，同一文本任意次调用得到完全相同的特征。
// 特征组成（权重体现「等价 = 同意图 + 同实体」）：
//   1. 拉丁/数字词（iphone、15、ORD-1001…）
//   2. 中文单字与相邻二元组（字面/近义改写的共享骨架）
//   3. 领域同义词概念（多少钱/价格/价钱 → c:price）
//   4. 规范实体（iPhone 15 / 苹果15 → @p:iphone15，权重最高：实体不同就是两件事）

export const VECTOR_VERSION = 'zh-lex-1';

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

// 32 位 FNV-1a：确定性哈希，用于上下文指纹与稠密哈希向量
export function fnv1a(str) {
  let h = FNV_OFFSET;
  const s = String(str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, FNV_PRIME);
  }
  return h >>> 0;
}

// 归一化：NFKC（全角/兼容字符）+ 小写；标点与空白统一成空格，保留中日韩文字与字母数字
export function normalizeText(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, ' ')
    .trim();
}

// 字母与数字交界处插空格，使 iphone15 → iphone 15、ord1001 → ord 1001
function splitLetterDigit(s) {
  return s
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-z])/g, '$1 $2');
}

// 领域同义词 → 规范概念。权重向「语义槽位」倾斜：同义改写只要抽到同一概念/实体，
// 余弦就高；字面重叠但意图/实体不同的陷阱对被压到阈值以下。
export const CONCEPT_LEXICON = [
  { feature: 'c:price', weight: 2.3, patterns: [/多少钱/, /价格/, /价钱/, /价位/, /售价/, /报价/, /啥价/, /费用多少/, /卖多少/, /金价/] },
  { feature: 'c:stock', weight: 2.3, patterns: [/有货/, /现货/, /库存/, /存货/, /还能买/, /能买/, /能下单/, /可以下单/, /上架/, /缺货/, /没货/] },
  { feature: 'c:return', weight: 1.0, patterns: [/退货/, /退换/, /退掉/, /退回/] },
  { feature: 'c:return_policy', weight: 2.7, patterns: [/退货政策/, /退货规则/, /退货条件/, /退货期限/, /多久可以退/, /几天可以退/, /七天无理由/, /7天无理由/, /无理由/, /有啥条件/, /什么条件/, /能退吗/, /可以退/, /多久能退/, /想退/] },
  { feature: 'c:return_flow', weight: 2.7, patterns: [/退货流程/, /退货步骤/, /申请退货/, /怎么退/, /如何退/, /退货怎么/, /发起退货/, /想退货/, /退货操作/, /怎么操作/, /如何操作/, /退货怎么办/, /办理退货/, /在哪儿申请/, /哪里申请/, /申请入口/, /入口在哪/, /步骤是啥/, /的步骤/, /寄回去/, /寄回/] },
  { feature: 'c:refund', weight: 2.1, patterns: [/退款/, /退钱/, /退款多久/] },
  { feature: 'c:coupon', weight: 1.0, patterns: [/优惠券/, /优惠卷/, /满减/, /折扣券/, /领券/] },
  { feature: 'c:coupon_use', weight: 2.6, patterns: [/怎么用/, /使用优惠/, /用优惠券/, /券怎么用/, /叠加/, /怎么选/, /在哪儿选/, /哪里选/, /在哪选/, /结算/, /下单怎么/, /一起用/, /两张/, /券.*用/, /选券/] },
  { feature: 'c:coupon_expire', weight: 2.6, patterns: [/过期/, /失效/, /有效期/, /到期/] },
  { feature: 'c:freight', weight: 2.3, patterns: [/运费/, /邮费/, /谁承担/, /谁出/, /包邮/, /自己掏/] },
  { feature: 'c:shipping', weight: 1.9, patterns: [/发货/, /快递/, /物流/, /配送/, /送到/, /多久到/, /几天到/, /派送/, /当天发/, /能发吗/] },
  { feature: 'c:order', weight: 1.2, patterns: [/订单/, /单子/, /order/] },
  { feature: 'c:order_status', weight: 2.7, patterns: [/到哪了/, /到哪/, /物流状态/, /订单状态/, /查到哪/, /跟踪/, /物流信息/] },
  { feature: 'c:reset_password', weight: 2.7, patterns: [/重置密码/, /找回密码/, /找回.{0,4}密码/, /密码.{0,10}找回/, /找回/, /忘记密码/, /密码忘了/, /密码找回/, /重置账号密码/] },
  { feature: 'c:invoice', weight: 2.3, patterns: [/发票/, /开票/, /电子发票/] },
  { feature: 'c:warranty', weight: 2.3, patterns: [/保修/, /质保/, /保修期/, /三包/, /质保期/] },
  { feature: 'c:account', weight: 1.0, patterns: [/账号/, /账户/, /登录/, /登陆/] },
];

// 规范实体：商品 SKU、订单号、行情标的。命中后写高权重规范特征，
// 让「iPhone 15 多少钱」与「iPhone 16 多少钱」即使字面高度相似也落在不同向量上。
export const ENTITY_LEXICON = [
  { feature: '@p:iphone15', weight: 3.8, patterns: [/iphone\s?15/, /iphone\s?十五/, /苹果\s?15(?!\s?pro)/, /苹果十五/, /ip\s?15/] },
  { feature: '@p:iphone16', weight: 3.8, patterns: [/iphone\s?16/, /苹果\s?16/, /苹果十六/, /ip\s?16/] },
  { feature: '@p:macbookair13', weight: 3.8, patterns: [/macbook\s?air/, /mac\s?book\s?air/, /苹果笔记本\s?air/, /超薄本\s?air/, /苹果超薄本/, /\bmba\b/] },
  { feature: '@p:macbookpro14', weight: 3.8, patterns: [/macbook\s?pro/, /mac\s?book\s?pro/, /苹果笔记本\s?pro/, /苹果\s?pro/, /pro\s?笔记本/, /\bmbp\b/] },
  { feature: '@m:gold', weight: 3.2, patterns: [/黄金/, /金价/, /足金/] },
];

// 订单号统一规范成 @o:ORD-<digits>（ORD-1001 / ord1001 / 订单1001 同指一单）
function orderEntityFeatures(norm, acc) {
  const re = /(?:ord|订单)\s?-?\s?(\d{3,})/g;
  let m;
  while ((m = re.exec(norm)) !== null) {
    const id = `@o:ORD-${m[1]}`;
    acc.set(id, (acc.get(id) ?? 0) + 3.8);
  }
}

const W_CJK_UNIGRAM = 0.16;
const W_CJK_BIGRAM = 0.38;
const W_LATIN_TOKEN = 0.55;

// 提取加权稀疏特征：返回 Map<feature, weight>（未归一化）
export function featureMap(text) {
  const norm = splitLetterDigit(normalizeText(text));
  const feat = new Map();
  const add = (f, w) => feat.set(f, (feat.get(f) ?? 0) + w);

  // 字面骨架：拉丁/数字词 + 中文单字/二元组
  const tokens = norm.match(/[a-z0-9]+|[一-鿿]+/g) ?? [];
  for (const tok of tokens) {
    if (/^[a-z0-9]+$/.test(tok)) {
      add(tok, W_LATIN_TOKEN);
    } else {
      for (let i = 0; i < tok.length; i++) add(`字:${tok[i]}`, W_CJK_UNIGRAM);
      for (let i = 0; i + 1 < tok.length; i++) add(`二:${tok[i]}${tok[i + 1]}`, W_CJK_BIGRAM);
    }
  }

  // 同义词概念
  for (const lex of CONCEPT_LEXICON) {
    if (lex.patterns.some((re) => re.test(norm))) add(lex.feature, lex.weight);
  }
  // 规范实体
  for (const ent of ENTITY_LEXICON) {
    if (ent.patterns.some((re) => re.test(norm))) add(ent.feature, ent.weight);
  }
  orderEntityFeatures(norm, feat);

  return feat;
}

// L2 归一化的稀疏向量（Map → Map<feature, unitWeight>）
export function sparseVector(text) {
  const raw = featureMap(text);
  let norm = 0;
  for (const w of raw.values()) norm += w * w;
  norm = Math.sqrt(norm) || 1;
  const v = new Map();
  for (const [f, w] of raw) v.set(f, w / norm);
  return v;
}

// 稀疏余弦：只遍历较小的向量；维度天然对齐（特征名即维度）
export function sparseCosine(a, b) {
  if (!a || !b || a.size === 0 || b.size === 0) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let dot = 0;
  for (const [f, w] of small) {
    const ow = large.get(f);
    if (ow !== undefined) dot += w * ow;
  }
  return dot; // 两侧都已 L2 归一化
}

// 稠密哈希向量（hashing trick）：可直接喂给 cache.mjs 的 createSemanticCache/cosine。
// 带符号哈希降低桶碰撞偏差；固定 dim 保证维度一致、可序列化。
export function hashVector(text, dim = 1024) {
  const raw = featureMap(text);
  const vec = new Array(dim).fill(0);
  for (const [f, w] of raw) {
    const h = fnv1a(`${VECTOR_VERSION}|${f}`);
    const bucket = h % dim;
    const sign = (h >>> 16) & 1 ? 1 : -1;
    vec[bucket] += sign * w;
  }
  let norm = 0;
  for (const x of vec) norm += x * x;
  norm = Math.sqrt(norm) || 1;
  return vec.map((x) => x / norm);
}

// 稳定的向量签名：同一文本两次调用 deepEqual（测试与重放确定性用）
export function vectorSignature(text) {
  return { version: VECTOR_VERSION, features: [...featureMap(text).entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)) };
}
