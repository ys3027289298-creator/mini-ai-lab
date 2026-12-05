
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, bias, multi, clarify, marginFor, learnThresholds, topicContinues } from '../src/intent.mjs';

test('高置信度直接判', () => {
  assert.equal(decide({ a: 0.9, b: 0.1 }).intent, 'a');
});
test('低于阈值走兜底', () => {
  assert.equal(decide({ a: 0.3 }).fallback, true);
});
test('空输入兜底', () => {
  assert.equal(decide({}).intent, 'unknown');
});
test('前两名接近时标记歧义', () => {
  const r = decide({ a: 0.8, b: 0.75 });
  assert.ok(r.ambiguous);
});
test('差距够大不歧义', () => {
  assert.equal(decide({ a: 0.9, b: 0.3 }).ambiguous, undefined);
});
test('上一轮意图拉高分数', () => {
  assert.ok(bias({ a: 0.5 }, 'a').a > 0.5);
});
test('拉高不超过一', () => {
  assert.equal(bias({ a: 0.95 }, 'a', { weight: 0.5 }).a, 1);
});
test('无上一轮不变', () => {
  assert.equal(bias({ a: 0.5 }, null).a, 0.5);
});
test('多意图按分数返回', () => {
  const r = multi({ a: 0.9, b: 0.6, c: 0.2 });
  assert.deepEqual(r.map((x) => x.intent), ['a', 'b']);
});
test('多意图限制数量', () => {
  assert.equal(multi({ a: 0.9, b: 0.8, c: 0.7, d: 0.6 }, { max: 2 }).length, 2);
});
test('歧义时给出澄清选项', () => {
  const c = clarify({ ambiguous: ['a', 'b'] });
  assert.equal(c.options.length, 2);
});
test('不歧义不澄清', () => {
  assert.equal(clarify({ intent: 'a' }), null);
});

// 误判代价定歧义带宽：退款/查订单是高代价对，分差要更大才敢硬判
test('高代价意图对的歧义带更宽', () => {
  const costs = { 'refund->order_query': 1 };
  assert.ok(marginFor('refund', 'order_query', { costs }) > marginFor('a', 'b', { costs }));
  // 分差 0.15：普通对不歧义，退款/查订单对歧义
  const scores = { refund: 0.8, order_query: 0.65 };
  assert.equal(decide(scores).ambiguous, undefined);
  assert.ok(decide(scores, { costs }).ambiguous);
});

// 各意图独立阈值：样本少、准确率低的意图阈值更高
test('样本少的意图阈值更高', () => {
  const t = learnThresholds({
    refund: { samples: 20, accuracy: 0.7 },
    order_query: { samples: 5000, accuracy: 0.99 },
  });
  assert.ok(t.refund > t.order_query);
  // 0.65 对订单查询够判，对退款不够
  assert.equal(decide({ order_query: 0.65 }, { thresholds: t }).intent, 'order_query');
  assert.equal(decide({ refund: 0.65 }, { thresholds: t }).fallback, true);
});

// 上下文偏置开关：话题不延续时不加偏置
test('话题切换时不加偏置', () => {
  const scores = { refund: 0.55, order_query: 0.5 };
  // 延续：偏置把 order_query 顶上去
  assert.ok(bias(scores, 'order_query', { continues: true }).order_query > scores.order_query);
  // 切换：原样返回，退款不被拉偏
  assert.equal(bias(scores, 'order_query', { continues: false }).order_query, 0.5);
});

test('话题延续判断', () => {
  assert.equal(topicContinues('我的订单到哪了', '订单什么时候发货'), true);
  assert.equal(topicContinues('我的订单到哪了', '我要退款'), false);
});

// 重放确定性：同一批问句跑两次，意图分布一致
test('重放两次分布一致', () => {
  const batch = [
    { refund: 0.7, order_query: 0.65 },
    { order_query: 0.9, refund: 0.1 },
    { refund: 0.5, order_query: 0.5 },
    { a: 0.6, b: 0.6 },
  ];
  const opts = { costs: { 'refund->order_query': 1 } };
  const run = () => batch.map((s) => JSON.stringify(decide(s, opts)));
  assert.deepEqual(run(), run());
});
