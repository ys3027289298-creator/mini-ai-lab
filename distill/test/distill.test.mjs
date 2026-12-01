
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { softmax, confidence, filterByConfidence, agreement, pickTemperature } from '../src/distill.mjs';

test('softmax 和为 1', () => {
  const p = softmax([1, 2, 3]);
  assert.ok(Math.abs(p.reduce((a, b) => a + b, 0) - 1) < 1e-9);
});
test('大 logit 概率大', () => {
  const p = softmax([1, 5]);
  assert.ok(p[1] > p[0]);
});
test('高温更平', () => {
  const hot = softmax([1, 5], 10);
  const cold = softmax([1, 5], 1);
  assert.ok(Math.abs(hot[1] - hot[0]) < Math.abs(cold[1] - cold[0]));
});
test('空输入返回空', () => {
  assert.deepEqual(softmax([]), []);
});
test('非法温度返回空', () => {
  assert.deepEqual(softmax([1], 0), []);
});

test('置信度取最大', () => {
  assert.equal(confidence([0.1, 0.7, 0.2]), 0.7);
});
test('空分布置信度为 0', () => {
  assert.equal(confidence([]), 0);
});

test('高置信样本保留', () => {
  const r = filterByConfidence([{ probs: [0.95, 0.05] }, { probs: [0.5, 0.5] }]);
  assert.equal(r.kept.length, 1);
  assert.equal(r.ratio, 0.5);
});
test('阈值可调', () => {
  const r = filterByConfidence([{ probs: [0.5, 0.5] }], { threshold: 0.4 });
  assert.equal(r.kept.length, 1);
});
test('空输入安全', () => {
  assert.equal(filterByConfidence([]).ratio, 0);
});

test('一致率计算', () => {
  assert.equal(agreement([{ student: 'a', teacher: 'a' }, { student: 'b', teacher: 'a' }]), 0.5);
});
test('全一致为 1', () => {
  assert.equal(agreement([{ student: 'a', teacher: 'a' }]), 1);
});
test('空输入为 0', () => {
  assert.equal(agreement([]), 0);
});

test('选得分最高的温度', () => {
  const r = pickTemperature([1, 2, 4], (t) => (t === 2 ? 10 : 5));
  assert.equal(r.t, 2);
});
test('空候选返回 null', () => {
  assert.equal(pickTemperature([], () => 1), null);
});
