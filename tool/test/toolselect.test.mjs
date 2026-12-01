
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildToolIndex, screen, selectTool, evalRecall, tuneThreshold,
  descCap, overLongDescriptions, screenLatency, schemaScore,
  disambiguateBySchema, findIndistinguishable, schemaSignature,
  RECALL_FLOOR, MAX_CANDIDATES,
} from '../src/toolselect.mjs';

// 确定性假嵌入器：每个概念一个维度的 multi-hot，纯词表命中、无随机
// 概念按领域分组，跨工具共用的词（订单/查询）自然落在共享维度上
const CONCEPTS = [
  '订单', '状态', '付款', '发货', '确认',
  '物流', '快递', '配送', '签收', '包裹', '到货', '到',
  '退款', '退货', '进度', '查询', '什么时候', '审核',
];
const embed = async (text) => CONCEPTS.map((c) => (text.includes(c) ? 1 : 0));

const TOOLS = [
  {
    name: 'query_order_status',
    description: '查询订单状态',
    examples: ['订单状态是什么', '订单付款了吗', '订单发货了吗', '我的订单确认了吗'],
    schema: { order_id: { type: 'string', required: true } },
  },
  {
    name: 'query_logistics',
    description: '查询物流轨迹',
    examples: ['物流到哪了', '快递什么时候配送', '包裹签收了吗', '什么时候到货'],
    schema: { tracking_no: { type: 'string', required: true } },
  },
  {
    name: 'query_refund',
    description: '查询退款进度',
    // 刻意避开「到/什么时候」，否则问句会被措辞串到退款域
    examples: ['退款进度查询', '退货流程查询', '退款审核状态'],
    schema: { order_id: { type: 'string', required: true }, reason: { type: 'string' } },
  },
];

test('订单什么时候到：选物流而不是订单状态', async () => {
  const indexed = await buildToolIndex(TOOLS, embed);
  const q = await embed('这个订单什么时候到');
  const r = selectTool(q, indexed, {});
  assert.equal(r.tool, 'query_logistics');
  // 召回优先：订单状态工具仍在候选里，只是没排第一
  assert.ok(r.candidates.includes('query_order_status'));
});

test('对照：纯关键词匹配会选错，向量筛不会', async () => {
  const indexed = await buildToolIndex(TOOLS, embed);
  const q = await embed('这个订单什么时候到');
  // 老办法：描述关键词命中数，两个工具描述都含「查询」，订单状态还多一个「订单」
  const kw = (goal) => TOOLS
    .map((t) => ({ name: t.name, hits: [...'订单查询'].filter((c) => t.description.includes(c) && goal.includes(c)).length }))
    .sort((a, b) => b.hits - a.hits);
  assert.equal(kw('这个订单什么时候到')[0].name, 'query_order_status');
  assert.equal(selectTool(q, indexed, {}).tool, 'query_logistics');
});

test('同一问句筛两次候选集完全一致', async () => {
  const indexed = await buildToolIndex(TOOLS, embed);
  const q = await embed('这个订单什么时候到');
  const a = screen(q, indexed, { threshold: 0.3 });
  const b = screen(q, indexed, { threshold: 0.3 });
  assert.deepEqual(a, b);
  // 重建索引也一致：索引构建本身无随机
  const indexed2 = await buildToolIndex(TOOLS, embed);
  assert.deepEqual(screen(q, indexed2, { threshold: 0.3 }), a);
});

test('阈值放宽只增不减（宁多勿少的单调性）', async () => {
  const indexed = await buildToolIndex(TOOLS, embed);
  const q = await embed('这个订单什么时候到');
  const tight = new Set(screen(q, indexed, { threshold: 0.6 }).candidates);
  const wide = screen(q, indexed, { threshold: 0.3 }).candidates;
  assert.ok([...tight].every((n) => wide.includes(n)));
});

test('调阈值：满足召回下限 0.95 且全量召回', async () => {
  const indexed = await buildToolIndex(TOOLS, embed);
  const cases = [
    { queryVec: await embed('我的订单付款了吗'), expect: 'query_order_status' },
    { queryVec: await embed('快递到哪了'), expect: 'query_logistics' },
    { queryVec: await embed('退款进度怎么样'), expect: 'query_refund' },
  ];
  const r = tuneThreshold(cases, indexed);
  assert.equal(r.ok, true);
  assert.ok(r.recall >= RECALL_FLOOR);
  assert.equal(r.recall, 1);
});

test('候选数硬上限十个，截断如实标记且算漏召回', async () => {
  const many = Array.from({ length: 12 }, (_, i) => ({
    name: `tool_${i}`,
    description: '通用查询',
    examples: ['通用查询'], // 样例完全一致 → 得分相同，靠固定次序裁决
    schema: {},
  }));
  const indexed = await buildToolIndex(many, embed);
  const q = await embed('查询');
  const r = screen(q, indexed, { threshold: 0.3 });
  assert.equal(r.candidates.length, MAX_CANDIDATES);
  assert.equal(r.truncated, true);
  assert.equal(r.dropped.length, 2);
  // 被上限挤掉的正确工具，召回率里必须看得见
  const rec = evalRecall([{ queryVec: q, expect: 'tool_11' }], indexed, { threshold: 0.3 });
  assert.equal(rec.recall, 0);
});

test('阈值过严候选为空时显式返回空，不瞎选', async () => {
  const indexed = await buildToolIndex(TOOLS, embed);
  const r = selectTool(await embed('物流'), indexed, {}, { threshold: 0.999 });
  assert.equal(r.tool, null);
  assert.equal(r.reason, 'empty_candidate');
});

test('样例高度重合的工具对会被识别', async () => {
  const twins = [
    { name: 'a', description: '订单查询', examples: ['订单查询'], schema: { order_id: { type: 'string', required: true } } },
    { name: 'b', description: '订单查询', examples: ['订单查询'], schema: { tracking_no: { type: 'string', required: true } } },
  ];
  const indexed = await buildToolIndex(twins, embed);
  const pairs = findIndistinguishable(indexed);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].score, 1);
});

test('文本筛不开时按入参结构区分：给了单号选物流工具', async () => {
  const twins = [
    { name: 'order_status', examples: ['订单查询'], schema: { order_id: { type: 'string', required: true } } },
    { name: 'logistics', examples: ['订单查询'], schema: { tracking_no: { type: 'string', required: true } } },
  ];
  const indexed = await buildToolIndex(twins, embed);
  const q = await embed('订单查询到哪了');
  const r = selectTool(q, indexed, { tracking_no: 'SF123' });
  assert.equal(r.reason, 'schema');
  assert.equal(r.tool, 'logistics');
  // 直接调结构区分：平票时回退注册次序（order_status 先注册），保证确定性
  assert.equal(disambiguateBySchema(['logistics', 'order_status'], indexed, {}), 'order_status');
});

test('入参打分：类型不符不得分，必填权重更高', () => {
  const schema = { id: { type: 'string', required: true }, note: { type: 'string' } };
  assert.equal(schemaScore(schema, { id: 'X1', note: 'n' }), 3);
  assert.equal(schemaScore(schema, { id: 123 }), 0);
  assert.equal(schemaScore(schema, { note: 'n' }), 1);
  assert.notEqual(schemaSignature(schema), schemaSignature({ id: { type: 'number', required: true }, note: { type: 'string' } }));
});

test('描述长度上限 = 剩余预算/工具数，并留余量', () => {
  const cap = descCap(1000, 10);
  assert.equal(cap, 90);
  const tools = [
    { name: 'short', description: 'x'.repeat(50) },
    { name: 'long', description: 'x'.repeat(120) },
  ];
  assert.deepEqual(overLongDescriptions(tools, 200), ['long']); // cap = floor(180/2)=90
});

test('筛一次的延迟 = 一次查询嵌入 + 工具数×单次比对', () => {
  assert.equal(screenLatency(50, { embedMs: 20, compareMs: 0.2 }), 30);
});
