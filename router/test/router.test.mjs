
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickModel, scoreComplexity, withFallback, summarize } from '../src/router.mjs';

const models = [
  { name: 'small', cost: 1, maxComplexity: 2 },
  { name: 'big', cost: 10, maxComplexity: 10 },
];
test('简单问题选便宜的', () => {
  assert.equal(pickModel('你好', models).name, 'small');
});
test('复杂问题选强的', () => {
  const q = '```code```\n1. 第一步\n2. 第二步\n3. 第三步\n请分析';
  assert.equal(pickModel(q, models).name, 'big');
});
test('预算限制排除贵的', () => {
  assert.equal(pickModel('你好', models, { budgetPerCall: 5 }).name, 'small');
});
test('无可用模型返回 null', () => {
  assert.equal(pickModel('你好', [], {}), null);
});

test('短问题复杂度低', () => {
  assert.equal(scoreComplexity('hi'), 0);
});
test('长问题复杂度高', () => {
  assert.ok(scoreComplexity('x'.repeat(300)) >= 2);
});
test('代码块加分', () => {
  assert.ok(scoreComplexity('```a```') >= 2);
});
test('多步指令加分', () => {
  assert.ok(scoreComplexity('1. a 2. b 3. c') >= 2);
});

test('第一个成功就用', async () => {
  const r = await withFallback(['a', 'b'], async (m) => m)(null);
  assert.equal(r.model, 'a');
});
test('失败后切备用', async () => {
  const r = await withFallback(['a', 'b'], async (m) => { if (m === 'a') throw new Error('x'); return m; })(null);
  assert.equal(r.model, 'b');
});
test('全部失败返回错误', async () => {
  const r = await withFallback(['a'], async () => { throw new Error('x'); })(null);
  assert.equal(r.ok, false);
});

test('统计各模型次数', () => {
  const s = summarize([{ model: 'a', cost: 2 }, { model: 'a', cost: 4 }]);
  assert.equal(s[0].n, 2);
  assert.equal(s[0].avgCost, 3);
});
test('按次数降序', () => {
  const s = summarize([{ model: 'b' }, { model: 'a' }, { model: 'a' }]);
  assert.equal(s[0].model, 'a');
});
