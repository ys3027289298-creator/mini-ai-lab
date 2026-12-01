
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { precision, recall, f1, byGroup, regressions, significant, ndcgAtK, relativeQualityDrop, passesLossBudget } from '../src/eval.mjs';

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

test('NDCG 完美排序为 1', () => {
  assert.equal(ndcgAtK(['a', 'b', 'c'], { a: 3, b: 2, c: 1 }, 3), 1);
});
test('NDCG 不相关排序为 0', () => {
  assert.equal(ndcgAtK(['x', 'y'], { a: 3 }, 2), 0);
});
test('NDCG 逆序介于 0 和 1 之间且支持 Map/数组相关性', () => {
  const rel = new Map([['a', 3], ['b', 2], ['c', 1]]);
  const v = ndcgAtK(['c', 'b', 'a'], rel, 3);
  assert.ok(v > 0 && v < 1);
  const v2 = ndcgAtK(['c', 'b', 'a'], [['a', 3], ['b', 2], ['c', 1]], 3);
  assert.ok(Math.abs(v - v2) < 1e-12);
});
test('NDCG@k 只看前 k，截断不同结果不同', () => {
  const rel = { a: 3, b: 2, c: 1 };
  assert.equal(ndcgAtK(['a', 'b', 'c'], rel, 1), 1); // 首位即最高相关
  const ranking = ['b', 'a', 'c'];
  assert.notEqual(ndcgAtK(ranking, rel, 2), ndcgAtK(ranking, rel, 3));
  assert.ok(ndcgAtK(ranking, rel, 3) < 1); // 非理想序
});

test('相对损失与两成预算门禁', () => {
  assert.ok(Math.abs(relativeQualityDrop(0.9, 0.72) - 0.2) < 1e-12);
  assert.equal(passesLossBudget(0.9, 0.72, 0.2), true);
  assert.equal(passesLossBudget(0.9, 0.7, 0.2), false);
  assert.equal(passesLossBudget(0.8, 0.95, 0.2), true); // 新方案更好
  assert.equal(passesLossBudget(0, 0, 0.2), true);
});
