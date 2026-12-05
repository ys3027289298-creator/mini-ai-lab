
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, bias, multi, clarify } from '../src/intent.mjs';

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
