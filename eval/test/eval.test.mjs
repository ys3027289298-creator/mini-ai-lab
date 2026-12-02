
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { precision, recall, f1, byGroup, regressions, significant, sampleSizeForMde, regressionGate } from '../src/eval.mjs';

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

test('评测集大小由最小退化幅度反推', () => {
  const n = sampleSizeForMde({ mde: 0.05, baseline: 0.9 });
  // 期望约 526，误差不超过两成
  assert.ok(Math.abs(n - 526) / 526 <= 0.2);
});
test('想检测的退化越小，需要的样本越大', () => {
  const n5 = sampleSizeForMde({ mde: 0.05 });
  const n2 = sampleSizeForMde({ mde: 0.02 });
  assert.ok(n2 > n5);
});
test('退化幅度非法时返回 0', () => {
  assert.equal(sampleSizeForMde({ mde: 0 }), 0);
  assert.equal(sampleSizeForMde({ mde: 0.9, baseline: 0.9 }), 0);
});
test('不支持的显著性水平直接抛错', () => {
  assert.throws(() => sampleSizeForMde({ mde: 0.05, alpha: 0.3 }));
});

test('门禁：掉分超阈值被拦住', () => {
  const r = regressionGate({ score: 0.9, n: 200 }, { score: 0.84, n: 200 }, { maxDrop: 0.02 });
  assert.equal(r.pass, false);
  assert.equal(r.reason, 'regression');
  assert.equal(r.drop, 0.06);
});
test('门禁：阈值内放行', () => {
  const r = regressionGate({ score: 0.9, n: 200 }, { score: 0.89, n: 200 }, { maxDrop: 0.02 });
  assert.equal(r.pass, true);
});
test('门禁：样本量缩水会被标记', () => {
  const r = regressionGate({ score: 0.9, n: 200 }, { score: 0.895, n: 100 });
  assert.equal(r.undersized, true);
});
