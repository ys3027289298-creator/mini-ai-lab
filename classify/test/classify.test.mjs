
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, calibrate, resolveExclusive, perClassThreshold } from '../src/classify.mjs';

test('单标签取最高', () => {
  assert.deepEqual(decide({ a: 0.9, b: 0.3 }).labels, ['a']);
});
test('低于阈值拒识', () => {
  assert.equal(decide({ a: 0.2 }).reason, 'low_confidence');
});
test('空输入拒识', () => {
  assert.equal(decide({}).reason, 'empty');
});
test('多标签取所有过阈值的', () => {
  const r = decide({ a: 0.9, b: 0.7, c: 0.1 }, { multiLabel: true });
  assert.deepEqual(r.labels.sort(), ['a', 'b']);
});
test('多标签限制数量', () => {
  const r = decide({ a: 0.9, b: 0.8, c: 0.7, d: 0.6 }, { multiLabel: true, maxLabels: 2 });
  assert.equal(r.labels.length, 2);
});
test('非法分数被忽略', () => {
  assert.equal(decide({ a: NaN, b: 0.9 }).labels[0], 'b');
});
test('校准压低高分', () => {
  assert.ok(calibrate(0.9) < 0.9);
});
test('校准结果夹在 0-1', () => {
  assert.equal(calibrate(2, { slope: 1 }), 1);
});
test('负分夹到 0', () => {
  assert.equal(calibrate(0, { slope: 1, bias: -1 }), 0);
});
test('互斥类别只留第一个', () => {
  assert.deepEqual(resolveExclusive(['a', 'b'], [['a', 'b']]), ['a']);
});
test('不互斥都留', () => {
  assert.deepEqual(resolveExclusive(['a', 'c'], [['a', 'b']]).sort(), ['a', 'c']);
});
test('样本充足用基础阈值', () => {
  assert.equal(perClassThreshold(0.5, 100), 0.5);
});
test('样本少时阈值降低', () => {
  assert.ok(perClassThreshold(0.5, 10) < 0.5);
});
test('最低不低于一半', () => {
  assert.equal(perClassThreshold(0.5, 0), 0.25);
});
