
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { precision, recall, f1, byGroup, regressions, significant } from '../src/eval.mjs';

test('精确率', () => {
  assert.equal(precision(1, 1), 0.5);
});
test('零分母返回 0', () => {
  assert.equal(precision(0, 0), 0);
});
test('召回率', () => {
  assert.equal(recall(1, 3), 0.25);
});
test('F1 平衡', () => {
  assert.ok(Math.abs(f1(0.5, 0.5) - 0.5) < 1e-9);
});
test('F1 零分子', () => {
  assert.equal(f1(0, 0), 0);
});

test('分组聚合', () => {
  const r = byGroup([{ group: 'a', v: 1 }, { group: 'a', v: 0 }, { group: 'b', v: 1 }], (c) => c.v);
  assert.equal(r.length, 2);
  assert.equal(r[0].score, 0.5);
});
test('按分数升序，最差在前', () => {
  const r = byGroup([{ group: 'a', v: 1 }, { group: 'b', v: 0 }], (c) => c.v);
  assert.equal(r[0].group, 'b');
});
test('缺分组归 all', () => {
  const r = byGroup([{ v: 1 }], (c) => c.v);
  assert.equal(r[0].group, 'all');
});

test('回归检测', () => {
  const r = regressions([{ group: 'a', score: 0.9 }], [{ group: 'a', score: 0.8 }]);
  assert.equal(r.length, 1);
  assert.ok(r[0].drop > 0.09);
});
test('未超阈值不算回归', () => {
  assert.equal(regressions([{ group: 'a', score: 0.90 }], [{ group: 'a', score: 0.895 }]).length, 0);
});
test('新分组不比较', () => {
  assert.equal(regressions([], [{ group: 'x', score: 0.1 }]).length, 0);
});

test('大样本差异显著', () => {
  assert.equal(significant({ score: 0.9, n: 1000 }, { score: 0.5, n: 1000 }), true);
});
test('小样本差异不显著', () => {
  assert.equal(significant({ score: 0.6, n: 2 }, { score: 0.5, n: 2 }), false);
});
