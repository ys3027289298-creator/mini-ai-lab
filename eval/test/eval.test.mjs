
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  precision, recall, f1, byGroup, regressions, significant,
  normalizedMatch, scoreCases, normInv,
  sampleSizeMargin, sampleSizeImprovement, sampleSizeTwoProportions, detectableDelta,
  decomposeGap, scoreDrift, comparabilityLoss, idTurnover, compareEvalModes,
} from '../src/eval.mjs';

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

// ---------- 确定性评分 ----------
test('归一化判分忽略大小写空白标点', () => {
  assert.equal(normalizedMatch(' 北京，月季！', '北京月季'), true);
  assert.equal(normalizedMatch('2189万人', '2487万人'), false);
});
test('scoreCases 计数正确且无随机', () => {
  const cases = [{ id: 1, a: 'x' }, { id: 2, a: 'y' }, { id: 3, a: 'z' }];
  const predict = (c) => (c.id === 1 ? 'x' : 'wrong');
  const r1 = scoreCases(cases, predict);
  const r2 = scoreCases(cases, predict);
  assert.equal(r1.score, 1 / 3);
  assert.equal(r1.correct, 1);
  assert.deepEqual(r1.results.map((x) => x.correct), r2.results.map((x) => x.correct));
});

// ---------- 样本量下限 ----------
test('正态分位数 0.975 ≈ 1.96', () => {
  assert.ok(Math.abs(normInv(0.975) - 1.959964) < 1e-5);
  assert.ok(Math.abs(normInv(0.8) - 0.841621) < 1e-5);
});
test('δ=1pp 保守样本量下限 = 9604', () => {
  const r = sampleSizeMargin({ p: 0.5, delta: 0.01 });
  assert.equal(r.n, 9604);
});
test('样本量与最小提升平方反比', () => {
  const n1 = sampleSizeMargin({ delta: 0.01 }).n;
  const n2 = sampleSizeMargin({ delta: 0.02 }).n;
  const nHalf = sampleSizeMargin({ delta: 0.005 }).n;
  assert.equal(n2, 2401);
  assert.ok(Math.abs(n1 / n2 - 4) < 1e-9);
  assert.ok(nHalf > 38000 && nHalf < 39000);
  // 反推半宽：n=9604,p=0.5 时约 1pp
  assert.ok(Math.abs(detectableDelta({ n: 9604, p: 0.5 }) - 0.01) < 1e-4);
});
test('功效口径样本量随 δ 减小而增大', () => {
  const a = sampleSizeImprovement({ p0: 0.73, delta: 0.02 });
  const b = sampleSizeImprovement({ p0: 0.73, delta: 0.01 });
  assert.ok(b.n > a.n * 3);
  const ab = sampleSizeTwoProportions({ p1: 0.73, p2: 0.74 });
  assert.ok(ab.nPerArm > 20000);
  assert.equal(ab.nTotal, ab.nPerArm * 2);
  assert.throws(() => sampleSizeTwoProportions({ p1: 0.5, p2: 0.5 }));
});

// ---------- 差距分解 ----------
test('decomposeGap 把 18 个点拆成 10+6+2 并闭环', () => {
  const r = decomposeGap([
    { factor: 'raw', score: 0.89 },
    { factor: 'clean', score: 0.79 },
    { factor: 'mt', score: 0.73 },
  ], { targetScore: 0.71 });
  assert.ok(Math.abs(r.items[0].delta - 0.1) < 1e-12);
  assert.ok(Math.abs(r.items[1].delta - 0.06) < 1e-12);
  assert.ok(Math.abs(r.items[2].delta - 0.02) < 1e-12);
  assert.ok(Math.abs(r.sumDeltas - 0.18) < 1e-12);
  assert.ok(Math.abs(r.totalGap - 0.18) < 1e-12);
  assert.equal(r.closed, true);
});
test('分解闭环误差在容差内即判 closed', () => {
  const r = decomposeGap([{ score: 0.9 }, { score: 0.8 }], { targetScore: 0.71, tolerance: 0.02 });
  assert.equal(r.closed, true);
  assert.ok(r.closureError < 1e-9 || r.closureError <= 0.02);
});

// ---------- 评测方式对照 ----------
test('配对固定集可比性损失为 0，独立新采样为正', () => {
  assert.equal(comparabilityLoss([{ n: 400, score: 0.73, paired: true }, { n: 400, score: 0.74, paired: true }]), 0);
  const c = comparabilityLoss([{ n: 400, correct: 284 }, { n: 400, correct: 280 }]);
  assert.ok(c > 0.02 && c < 0.05);
  assert.equal(idTurnover([['a', 'b'], ['a', 'b']]), 0);
  assert.equal(idTurnover([['a'], ['b']]), 1);
});
test('scoreDrift 有真值时给 RMS 与平均偏差', () => {
  const d = scoreDrift({ scores: [0.8, 0.82], truth: [0.7, 0.72] });
  assert.ok(Math.abs(d.rms - 0.1) < 1e-9);
  assert.ok(Math.abs(d.meanBias - 0.1) < 1e-9);
});
test('compareEvalModes 按两项指标排序并给出 choice', () => {
  const r = compareEvalModes([
    { name: 'fixed', scores: [0.8, 0.81], truth: [0.7, 0.7], periods: [{ n: 100, score: 0.8, paired: true }, { n: 100, score: 0.81, paired: true }], idSets: [['x'], ['x']] },
    { name: 'fresh', scores: [0.7, 0.71], truth: [0.7, 0.7], periods: [{ n: 100, score: 0.7 }, { n: 100, score: 0.71 }], idSets: [['a'], ['b']] },
  ], { delta: 0.01 });
  assert.equal(r.modes.length, 2);
  assert.ok(['fixed', 'fresh'].includes(r.choice));
  const fixed = r.modes.find((m) => m.name === 'fixed');
  assert.equal(fixed.comparabilityLoss, 0);
  assert.ok(fixed.risk < 20); // 漂移 0.1 量级 / 0.01 = 10
});
test('compareEvalModes 零漂移零可比损失的方式必胜', () => {
  const r = compareEvalModes([
    { name: 'good', scores: [0.7, 0.7], truth: [0.7, 0.7], periods: [{ n: 100, score: 0.7, paired: true }, { n: 100, score: 0.7, paired: true }] },
    { name: 'bad', scores: [0.9, 0.9], truth: [0.7, 0.7], periods: [{ n: 10, score: 0.9 }, { n: 10, score: 0.9 }] },
  ]);
  assert.equal(r.choice, 'good');
});
