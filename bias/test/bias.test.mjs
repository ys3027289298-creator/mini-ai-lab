
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { balance, stereotype, sampleGap, suggest } from '../src/bias.mjs';

const G = ['男', '女'];
test('均衡时不偏斜', () => {
  const r = balance(['男员工', '女员工'], G);
  assert.equal(r.skew, 0);
});
test('只提一个群体时偏斜为一', () => {
  const r = balance(['男员工', '男员工'], G);
  assert.equal(r.skew, 1);
});
test('比例与计数一致', () => {
  const r = balance(['男', '女', '男'], G);
  assert.equal(r.counts['男'], 2);
});
test('空文本安全', () => {
  const r = balance([], G);
  assert.equal(r.skew, 0);
});
test('高频共现被识别', () => {
  const r = stereotype(['女护士', '女护士', '男医生'], ['女', '男'], ['护士', '医生'], { threshold: 0.5 });
  assert.ok(r.some((x) => x.group === '女' && x.trait === '护士'));
});
test('低频不报', () => {
  const r = stereotype(['女护士', '女教师', '女工人'], ['女'], ['护士'], { threshold: 0.9 });
  assert.equal(r.length, 0);
});
test('组内无样本跳过', () => {
  assert.equal(stereotype(['男员工'], ['女'], ['护士']).length, 0);
});
test('样本均衡', () => {
  assert.equal(sampleGap({ a: 50, b: 50 }).ok, true);
});
test('样本过少被指出', () => {
  assert.deepEqual(sampleGap({ a: 95, b: 5 }).low, ['b']);
});
test('空样本报错', () => {
  assert.equal(sampleGap({}).reason, 'empty');
});
test('偏斜小不处理', () => {
  assert.equal(suggest(0.1).action, 'none');
});
test('偏斜大建议重平衡', () => {
  assert.equal(suggest(0.5).action, 'rebalance');
});
