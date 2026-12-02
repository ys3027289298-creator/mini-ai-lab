
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { precision, recall, f1, byGroup, regressions, significant, sampleSizeForDrop, expandDataset, coverage, syncCheck } from '../src/eval.mjs';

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

// ---- 对比样本量由想检测的最小退化反推 ----
test('基线 0.9 检测 2 个百分点退化约需每组 3.8k', () => {
  const n = sampleSizeForDrop({ baseline: 0.9, minDrop: 0.02 });
  assert.ok(Math.abs(n - 3841) / 3841 <= 0.2, `n=${n} 超出两成容差`);
});
test('想检测的退化越小，需要的样本越多', () => {
  const big = sampleSizeForDrop({ baseline: 0.9, minDrop: 0.05 });
  const small = sampleSizeForDrop({ baseline: 0.9, minDrop: 0.01 });
  assert.ok(small > big);
});
test('提高检验功效要加样本', () => {
  const p80 = sampleSizeForDrop({ baseline: 0.8, minDrop: 0.03, power: 0.8 });
  const p95 = sampleSizeForDrop({ baseline: 0.8, minDrop: 0.03, power: 0.95 });
  assert.ok(p95 > p80);
});
test('非法退化幅度返回 -1', () => {
  assert.equal(sampleSizeForDrop({ baseline: 0.5, minDrop: 0 }), -1);
  assert.equal(sampleSizeForDrop({ baseline: 0.01, minDrop: 0.5 }), -1);
});

// ---- 评测集跟着改动同步扩充 ----
test('扩充只加入新样本并按 id 去重', () => {
  const cases = [{ id: 1, group: 'a' }];
  const r = expandDataset(cases, [{ id: 1, group: 'a' }, { id: 2, group: 'b' }, { group: 'c' }]);
  assert.equal(r.added, 2);
  assert.equal(r.cases.length, 3);
});
test('覆盖统计按分组计数且最少的在前', () => {
  const cov = coverage([{ group: 'a' }, { group: 'a' }, { group: 'b' }]);
  assert.deepEqual(cov, [{ group: 'b', n: 1 }, { group: 'a', n: 2 }]);
});
test('触及类别样本不足时同步检查不通过并给出缺口', () => {
  const cases = Array.from({ length: 5 }, (_, i) => ({ id: i, group: 'math' }));
  const r = syncCheck(cases, ['math', 'law'], { minPerGroup: 30 });
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing.map((x) => x.group), ['math', 'law']);
  assert.equal(r.missing[1].have, 0);
  assert.equal(r.missing[1].gap, 30);
});
test('所有触及类别达标后同步检查通过', () => {
  const cases = Array.from({ length: 30 }, (_, i) => ({ id: i, group: 'math' }));
  assert.equal(syncCheck(cases, ['math'], { minPerGroup: 30 }).ok, true);
});
