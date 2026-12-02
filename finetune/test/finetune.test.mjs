
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sampleRatio, lrAt, shouldStop, overfitting } from '../src/finetune.mjs';

test('按权重分配样本数', () => {
  const r = sampleRatio([{ name: 'a', weight: 3 }, { name: 'b', weight: 1 }], 400);
  assert.equal(r[0].n, 300);
});
test('权重为零返回空', () => {
  assert.deepEqual(sampleRatio([{ name: 'a', weight: 0 }], 100), []);
});
test('零总数返回空', () => {
  assert.deepEqual(sampleRatio([{ name: 'a', weight: 1 }], 0), []);
});

test('warmup 期间线性上升', () => {
  assert.ok(lrAt(50, { warmup: 100, base: 1e-5 }) < 1e-5);
});
test('warmup 结束达到峰值', () => {
  const lr = lrAt(100, { warmup: 100, totalSteps: 1000, base: 1e-5 });
  assert.ok(Math.abs(lr - 1e-5) < 1e-9);
});
test('末尾接近 0', () => {
  assert.ok(lrAt(1000, { totalSteps: 1000, base: 1e-5 }) < 1e-7);
});
test('非法步数返回 -1', () => {
  assert.equal(lrAt(-1), -1);
});

test('样本少不停', () => {
  assert.equal(shouldStop([1, 0.9]).stop, false);
});
test('连续不降要停', () => {
  const r = shouldStop([1, 0.5, 0.5, 0.5, 0.5], { patience: 3 });
  assert.equal(r.stop, true);
});
test('还在降不停', () => {
  assert.equal(shouldStop([1, 0.9, 0.8, 0.7, 0.6], { patience: 3 }).stop, false);
});
test('返回最好值', () => {
  assert.equal(shouldStop([1, 0.3, 0.5, 0.6], { patience: 1 }).best, 0.3);
});

test('训练降验证涨是过拟合', () => {
  const r = overfitting([1, 0.5], [1, 1.5], { gap: 0.1 });
  assert.equal(r.overfit, true);
});
test('都在降不是过拟合', () => {
  assert.equal(overfitting([1, 0.5], [1, 0.8]).overfit, false);
});
test('样本不足不判定', () => {
  assert.equal(overfitting([1], [1]).overfit, false);
});
