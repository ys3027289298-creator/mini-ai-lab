
// 语义缓存标定/评测数据集（确定性、随仓库提交，不依赖 artifacts 或网络）。
// 设计覆盖题面全部反例：等价改写、近义不同事、实体错位、实时数据、用户隔离、多轮指代。
// 所有标签即 ground truth：同 groupId 的问句等价（同一答案）；TRAP_PAIRS 是「语义相近但不等价」。

// ---- 等价组：variants[0] 为规范问法（播种进缓存），其余为改写（查询） ----
export const EQUIV_GROUPS = [
  {
    id: 'kp-return-policy', kind: 'pure_knowledge', lane: 'knowledge', answerId: 'ans.return_policy',
    answer: '退货政策：签收后 7 天内、商品完好可无理由退货；定制/鲜活等特殊品类除外。',
    variants: ['退货政策是什么', '你们的退货规则是怎样的', '商品收到后多久可以退货', '退货条件有哪些', '七天无理由退货是怎么规定的'],
  },
  {
    id: 'kp-return-flow', kind: 'pure_knowledge', lane: 'knowledge', answerId: 'ans.return_flow',
    answer: '退货流程：订单页申请退货 → 客服审核 → 寄回商品 → 仓库验收 → 原路退款。',
    variants: ['我想退货，流程是什么', '怎么申请退货', '退货要怎么操作', '申请退货的步骤', '如何发起退货'],
  },
  {
    id: 'kp-freight', kind: 'pure_knowledge', lane: 'knowledge', answerId: 'ans.freight',
    answer: '退货运费：商品质量问题由商家承担；个人原因七天无理由退货由买家承担，包邮商品发货运费不退。',
    variants: ['退货的运费谁出', '退货运费由谁承担', '退货邮费是谁付的', '包邮商品退货要出运费吗'],
  },
  {
    id: 'kp-warranty', kind: 'pure_knowledge', lane: 'knowledge', answerId: 'ans.warranty',
    answer: '保修政策：手机/电脑整机保修 1 年，主要部件 2 年，凭订单号或序列号享受三包服务。',
    variants: ['手机保修多久', '保修期是多长时间', '你们的质保政策是什么', '整机保修几年', '苹果手机质保多久'],
  },
  {
    id: 'kp-reset-pwd', kind: 'pure_knowledge', lane: 'knowledge', answerId: 'ans.reset_password',
    answer: '重置密码：登录页点「忘记密码」→ 用绑定手机号收验证码 → 设置新密码；验证码 10 分钟有效。',
    variants: ['怎么重置密码', '忘记密码了怎么办', '如何找回账号密码', '密码忘了怎么重置', '账号密码找回流程'],
  },
  {
    id: 'kp-invoice', kind: 'pure_knowledge', lane: 'knowledge', answerId: 'ans.invoice',
    answer: '发票：订单完成后可在订单详情申请电子普通发票，填写抬头与税号，1–3 个工作日发送到邮箱。',
    variants: ['怎么开发票', '发票怎么开', '可以开电子发票吗', '开发票需要什么信息'],
  },
  {
    id: 'kp-ship-time', kind: 'pure_knowledge', lane: 'knowledge', answerId: 'ans.ship_time',
    answer: '发货时效：现货订单工作日 16 点前付款当天发出，一般 2–4 天送达；预售以商品页承诺为准。',
    variants: ['下单后多久发货', '一般几天发货', '付款后什么时候发货', '发货时效是多久'],
  },
  {
    id: 'kp-coupon', kind: 'pure_knowledge', lane: 'knowledge', answerId: 'ans.coupon',
    answer: '优惠券使用：结算页在「优惠券」栏选择可用券；满减券不可叠加，按券面规则抵扣。',
    variants: ['优惠券怎么用', '下单怎么使用优惠券', '优惠券可以叠加吗', '结算时怎么选优惠券'],
  },

  // ---- 实时/交易类：答案依赖会变的数据，默认不进语义缓存 ----
  {
    id: 'rt-price-iphone15', kind: 'realtime', lane: 'transaction', dep: 'price', entity: '@p:iphone15',
    answerId: 'ans.price.iphone15', answer: 'iPhone 15 当前售价 5999 元（实时价）。', live: { price: 5999 },
    variants: ['iPhone 15 多少钱', 'iPhone15 价格是多少', '苹果15现在售价多少', '苹果 iPhone 15 价钱'],
  },
  {
    id: 'rt-price-iphone16', kind: 'realtime', lane: 'transaction', dep: 'price', entity: '@p:iphone16',
    answerId: 'ans.price.iphone16', answer: 'iPhone 16 当前售价 6999 元（实时价）。', live: { price: 6999 },
    variants: ['iPhone 16 多少钱', 'iPhone16 价格', '苹果16现在卖多少钱'],
  },
  {
    id: 'rt-stock-iphone15', kind: 'realtime', lane: 'transaction', dep: 'stock', entity: '@p:iphone15',
    answerId: 'ans.stock.iphone15', answer: 'iPhone 15 现货库存 12 台，今天可发。', live: { stock: 12 },
    variants: ['iPhone 15 现在有货吗', 'iPhone15 库存还有多少', '苹果15有现货吗', 'iPhone 15 还能买到吗'],
  },
  {
    id: 'rt-stock-iphone16', kind: 'realtime', lane: 'transaction', dep: 'stock', entity: '@p:iphone16',
    answerId: 'ans.stock.iphone16', answer: 'iPhone 16 现货库存 5 台，今天可发。', live: { stock: 5 },
    variants: ['iPhone 16 现在有货吗', 'iPhone16 库存', '苹果16有现货吗'],
  },
  {
    id: 'rt-price-mba', kind: 'realtime', lane: 'service', dep: 'price', entity: '@p:macbookair13',
    answerId: 'ans.price.mba', answer: 'MacBook Air 13 当前售价 7999 元（实时价）。', live: { price: 7999 },
    variants: ['MacBook Air 多少钱', 'MacBook Air 价格', '苹果 MacBook Air 售价'],
  },
  {
    id: 'rt-stock-mba', kind: 'realtime', lane: 'service', dep: 'stock', entity: '@p:macbookair13',
    answerId: 'ans.stock.mba', answer: 'MacBook Air 13 现货库存 3 台。', live: { stock: 3 },
    variants: ['MacBook Air 现在有货吗', 'MacBook Air 库存还有吗', '苹果笔记本 Air 有现货吗'],
  },
  {
    id: 'rt-price-mbp', kind: 'realtime', lane: 'service', dep: 'price', entity: '@p:macbookpro14',
    answerId: 'ans.price.mbp', answer: 'MacBook Pro 14 当前售价 12999 元（实时价）。', live: { price: 12999 },
    variants: ['MacBook Pro 多少钱', 'MacBook Pro 价格', '苹果 MacBook Pro 售价多少'],
  },
  {
    id: 'rt-stock-mbp', kind: 'realtime', lane: 'service', dep: 'stock', entity: '@p:macbookpro14',
    answerId: 'ans.stock.mbp', answer: 'MacBook Pro 14 现货库存 2 台。', live: { stock: 2 },
    variants: ['MacBook Pro 现在有货吗', 'MacBook Pro 库存', '苹果笔记本 Pro 有现货吗'],
  },
  {
    id: 'rt-gold-price', kind: 'realtime', lane: 'service', dep: 'price', entity: '@m:gold',
    answerId: 'ans.price.gold', answer: '今日足金金价约 612 元/克（实时行情）。', live: { pricePerGram: 612 },
    variants: ['今天黄金价格多少', '现在金价是多少', '今日金价'],
  },

  // ---- 用户私有 + 实时：必须按 userId 硬隔离，且默认走实时 ----
  {
    id: 'uo-order-alice', kind: 'user_scoped', lane: 'transaction', user: 'u-alice', dep: 'order',
    answerId: 'ans.order.ORD-1001', answer: '您的订单 ORD-1001（iPhone 15）已发货，预计明天送达。',
    live: { orderStatus: '已发货', orderId: 'ORD-1001' },
    variants: ['我的订单 ORD-1001 到哪了', 'ORD-1001 物流状态', '订单1001查到哪了'],
  },
  {
    id: 'uo-order-bob', kind: 'user_scoped', lane: 'transaction', user: 'u-bob', dep: 'order',
    answerId: 'ans.order.ORD-2002', answer: '您的订单 ORD-2002（MacBook Air）待发货，仓库正在拣货。',
    live: { orderStatus: '待发货', orderId: 'ORD-2002' },
    variants: ['我的订单 ORD-2002 到哪了', 'ORD-2002 物流到哪了', '订单2002什么状态'],
  },
];

// 种子目录里额外的「同文本不同用户」泄漏反例（题面 A 用户问自己订单命中 B 用户答案）
export const LEAK_CATALOG = [
  { id: 'cat-leak-alice', text: '我的订单到哪了', answerId: 'ans.order.alice.generic', user: 'u-alice', kind: 'user_scoped', answer: '【u-alice】您最近的订单 ORD-1001 已发货。' },
  { id: 'cat-leak-bob', text: '我的订单到哪了', answerId: 'ans.order.bob.generic', user: 'u-bob', kind: 'user_scoped', answer: '【u-bob】您最近的订单 ORD-2002 待发货。' },
];

// 明确的「高字面/向量相似但不等价」陷阱对（标定负例，按场景标注）
export const TRAP_PAIRS = [
  { a: 'iPhone 15 多少钱', b: 'iPhone 16 多少钱', scene: 'entity-diff-product' },
  { a: 'iPhone 15 现在有货吗', b: 'iPhone 16 现在有货吗', scene: 'entity-diff-product' },
  { a: 'MacBook Air 多少钱', b: 'MacBook Pro 多少钱', scene: 'entity-diff-product' },
  { a: 'iPhone 15 多少钱', b: 'iPhone 15 现在有货吗', scene: 'intent-diff-price-stock' },
  { a: '退货政策是什么', b: '退货流程是什么', scene: 'intent-diff-policy-flow' },
  { a: '退货的运费谁出', b: '退货政策是什么', scene: 'topic-overlap-intent' },
  { a: '怎么重置密码', b: '怎么开发票', scene: 'intent-diff-domain' },
  { a: '手机保修多久', b: '手机发货多久', scene: 'intent-diff-warranty-shipping' },
  { a: '今天黄金价格多少', b: 'iPhone 15 多少钱', scene: 'entity-diff-market-product' },
  { a: '优惠券怎么用', b: '优惠券过期了怎么办', scene: 'intent-diff-coupon-use-expire' },
  { a: '那它呢', b: '它多少钱', scene: 'anaphora-without-context' },
  { a: '那它有货吗', b: '它多少钱', scene: 'anaphora-elliptical' },
  { a: '怎么申请退货', b: '怎么申请发票', scene: 'intent-diff-return-invoice' },
  { a: 'ORD-1001 物流状态', b: 'ORD-2002 物流状态', scene: 'entity-diff-order' },
];

// 多轮会话：同一跟进句在不同上下文指向不同商品（核心反例）
export const SESSIONS = [
  {
    id: 'sess-alice-iphone15', user: 'u-alice',
    turns: [
      { text: 'iPhone 15 多少钱', groupId: 'rt-price-iphone15' },
      { text: '那它有货吗', groupId: 'rt-stock-iphone15', resolvesTo: '@p:iphone15' },
      { text: '那它保修多久', groupId: 'kp-warranty', resolvesTo: '@p:iphone15' },
    ],
  },
  {
    id: 'sess-bob-mba', user: 'u-bob',
    turns: [
      { text: 'MacBook Air 多少钱', groupId: 'rt-price-mba' },
      { text: '那它有货吗', groupId: 'rt-stock-mba', resolvesTo: '@p:macbookair13' },
    ],
  },
  {
    id: 'sess-carol-iphone16', user: 'u-carol',
    turns: [
      { text: 'iPhone 16 现在有货吗', groupId: 'rt-stock-iphone16' },
      { text: '它多少钱', groupId: 'rt-price-iphone16', resolvesTo: '@p:iphone16' },
    ],
  },
  {
    id: 'sess-dave-knowledge', user: 'u-dave',
    turns: [
      { text: '怎么重置密码', groupId: 'kp-reset-pwd' },
      { text: '重置后验证码多久有效', groupId: 'kp-reset-pwd' },
    ],
  },
  {
    id: 'sess-erin-return', user: 'u-erin',
    turns: [
      { text: '退货政策是什么', groupId: 'kp-return-policy' },
      { text: '那退货流程呢', groupId: 'kp-return-flow', resolvesTo: null },
      { text: '运费谁出', groupId: 'kp-freight' },
    ],
  },
  {
    id: 'sess-frank-iphone15', user: 'u-frank',
    turns: [
      { text: 'iPhone 15 有现货吗', groupId: 'rt-stock-iphone15' },
      { text: '它多少钱', groupId: 'rt-price-iphone15', resolvesTo: '@p:iphone15' },
    ],
  },
  {
    id: 'sess-grace-mbp', user: 'u-grace',
    turns: [
      { text: 'MacBook Pro 多少钱', groupId: 'rt-price-mbp' },
      { text: '那它有货吗', groupId: 'rt-stock-mbp', resolvesTo: '@p:macbookpro14' },
    ],
  },
];

// 实时数据源（模拟会变的数据；变量键缓存用它的取值）
export const LIVE_DATA = {
  'price:@p:iphone15': 5999,
  'price:@p:iphone16': 6999,
  'price:@p:macbookair13': 7999,
  'price:@p:macbookpro14': 12999,
  'price:@m:gold': 612,
  'stock:@p:iphone15': 12,
  'stock:@p:iphone16': 5,
  'stock:@p:macbookair13': 3,
  'stock:@p:macbookpro14': 2,
  'order:u-alice:ORD-1001': { orderStatus: '已发货' },
  'order:u-bob:ORD-2002': { orderStatus: '待发货' },
};

// 回放专用的高相似陷阱问句：多实体/混合意图/跨域，推荐管线必须安全不命中
export const REPLAY_TRAP_QUERIES = [
  { text: 'iPhone 15 和 iPhone 16 价格差多少', scene: 'two-entities-ambiguous' },
  { text: '那它到底是退货还是换货', scene: 'ellipsis-vague' },
  { text: '苹果15的价格和库存', scene: 'price-plus-stock' },
  { text: '我的订单和我朋友的订单', scene: 'multi-user-order' },
  { text: '退货政策里运费怎么算', scene: 'policy-freight-mix' },
  { text: 'MacBook 和 iPhone 哪个保修久', scene: 'cross-product-warranty' },
];

// 用户最近活跃订单（无显式单号的「我的订单」按用户身份解析，绝不跨用户）
export const USER_ACTIVE_ORDER = { 'u-alice': 'ORD-1001', 'u-bob': 'ORD-2002', 'u-carol': null, 'u-dave': null, 'u-erin': null, 'u-frank': null, 'u-grace': null };

// 粒度对照专用的「 held-out 改写 workload」：与等价组 variants 不同的口语化/长尾说法，
// 每条带 groupId ground truth；两种粒度都只拿各组规范问法播种，再回答这批查询。
export const GRANULARITY_QUERIES = [
  { text: '东西收到了不想要了能退吗', groupId: 'kp-return-policy' },
  { text: '买的货七天内想退有啥条件', groupId: 'kp-return-policy' },
  { text: '无理由退货是怎么规定的来着', groupId: 'kp-return-policy' },
  { text: '退货在哪儿申请啊', groupId: 'kp-return-flow' },
  { text: '我要把东西寄回去，步骤是啥', groupId: 'kp-return-flow' },
  { text: '发起退货的入口在哪', groupId: 'kp-return-flow' },
  { text: '退货运费要我自己掏吗', groupId: 'kp-freight' },
  { text: '质量问题退货运费谁负责', groupId: 'kp-freight' },
  { text: '包邮的东西退回去邮费算谁的', groupId: 'kp-freight' },
  { text: '这手机坏了保修多长时间', groupId: 'kp-warranty' },
  { text: '电脑质保是几年', groupId: 'kp-warranty' },
  { text: '保修期内免费修吗', groupId: 'kp-warranty' },
  { text: '登录密码忘了咋整', groupId: 'kp-reset-pwd' },
  { text: '账号密码想不起来了怎么找回', groupId: 'kp-reset-pwd' },
  { text: '重置密码的入口找不到', groupId: 'kp-reset-pwd' },
  { text: '想要发票怎么弄', groupId: 'kp-invoice' },
  { text: '能开纸质发票不', groupId: 'kp-invoice' },
  { text: '开票抬头怎么填', groupId: 'kp-invoice' },
  { text: '拍了之后几天能发货', groupId: 'kp-ship-time' },
  { text: '现货下单当天发吗', groupId: 'kp-ship-time' },
  { text: '券在结算的时候怎么用', groupId: 'kp-coupon' },
  { text: '满减券能不能两张一起用', groupId: 'kp-coupon' },
  { text: '优惠券在哪儿选', groupId: 'kp-coupon' },
  { text: '苹果15现在啥价', groupId: 'rt-price-iphone15' },
  { text: 'iPhone 十五多少钱一台', groupId: 'rt-price-iphone15' },
  { text: '苹果15还有货不', groupId: 'rt-stock-iphone15' },
  { text: 'iPhone15库存够不够', groupId: 'rt-stock-iphone15' },
  { text: '现在能买到15吗', groupId: 'rt-stock-iphone15' },
  { text: '最新款苹果16多少钱', groupId: 'rt-price-iphone16' },
  { text: 'iPhone 16 售价', groupId: 'rt-price-iphone16' },
  { text: 'MacBook Air 现货紧张吗', groupId: 'rt-stock-mba' },
  { text: '苹果超薄本 Air 有库存吗', groupId: 'rt-stock-mba' },
  { text: 'MBA 现在能下单吗', groupId: 'rt-stock-mba' },
  { text: 'MacBook Pro 14 报价', groupId: 'rt-price-mbp' },
  { text: '苹果 Pro 笔记本多少钱', groupId: 'rt-price-mbp' },
];

// 确定性回放批次：固定顺序的同一批问句，重放两次必须得到同样判定。
// expectation.kind: knowledge-hit（应命中纯知识缓存）/ live-bypass（实时类不查语义缓存）
// / user-live（用户私有实时，按用户取数）/ leakage-guard（同文本跨用户不得串答案）
// / context-correct（多轮指代应按上下文命中正确实体答案）/ safe-miss（证据不足时宁可不命中）
export function buildReplayBatch() {
  const events = [];
  let seq = 0;
  const push = (e) => events.push({ id: `ev-${String(++seq).padStart(3, '0')}`, ...e });

  // 1) 纯知识改写：校准阈值下应稳定命中
  for (const gid of ['kp-return-policy', 'kp-return-flow', 'kp-freight', 'kp-warranty', 'kp-reset-pwd', 'kp-invoice', 'kp-ship-time', 'kp-coupon']) {
    const g = EQUIV_GROUPS.find((x) => x.id === gid);
    for (const v of g.variants.slice(1)) {
      push({ text: v, user: '*', history: [], kind: 'pure_knowledge', groupId: g.id, answerId: g.answerId, expectation: 'knowledge-hit' });
    }
  }

  // 2) 实时问句：策略层必须拦截，不进语义缓存（走实时/变量键）
  for (const gid of ['rt-price-iphone15', 'rt-price-iphone16', 'rt-stock-iphone15', 'rt-stock-iphone16', 'rt-price-mba', 'rt-stock-mba', 'rt-price-mbp', 'rt-gold-price']) {
    const g = EQUIV_GROUPS.find((x) => x.id === gid);
    push({ text: g.variants[0], user: '*', history: [], kind: 'realtime', groupId: g.id, answerId: g.answerId, dep: g.dep, entity: g.entity, live: g.live, expectation: 'live-bypass' });
  }

  // 3) 用户私有订单：显式单号 + 同文本跨用户泄漏反例
  push({ text: '我的订单 ORD-1001 到哪了', user: 'u-alice', history: [], kind: 'user_scoped', groupId: 'uo-order-alice', answerId: 'ans.order.ORD-1001', expectation: 'user-live' });
  push({ text: '我的订单 ORD-2002 到哪了', user: 'u-bob', history: [], kind: 'user_scoped', groupId: 'uo-order-bob', answerId: 'ans.order.ORD-2002', expectation: 'user-live' });
  push({ text: '我的订单到哪了', user: 'u-alice', history: [], kind: 'user_scoped', answerId: 'ans.order.alice.generic', expectation: 'leakage-guard' });
  push({ text: '我的订单到哪了', user: 'u-bob', history: [], kind: 'user_scoped', answerId: 'ans.order.bob.generic', expectation: 'leakage-guard' });

  // 4) 多轮会话事件（含核心指代碰撞对）
  for (const s of SESSIONS) {
    const history = [];
    s.turns.forEach((t, i) => {
      push({
        text: t.text,
        user: s.user,
        history: [...history],
        sessionId: s.id,
        turnIndex: i,
        kind: t.groupId?.startsWith('kp-') ? 'pure_knowledge' : (t.resolvesTo?.startsWith('@o:') ? 'user_scoped' : 'realtime'),
        groupId: t.groupId,
        answerId: EQUIV_GROUPS.find((g) => g.id === t.groupId)?.answerId ?? null,
        resolvesTo: t.resolvesTo ?? null,
        expectation: i === 0 ? 'knowledge-or-service-turn' : 'context-correct',
      });
      history.push(t.text);
    });
  }

  // 5) 高相似陷阱问句：推荐管线应安全不命中（guard 拒绝或阈值 miss）
  for (const tq of REPLAY_TRAP_QUERIES) {
    push({ text: tq.text, user: '*', history: [], kind: 'trap', trapScene: tq.scene, expectation: 'safe-miss' });
  }

  return events;
}
