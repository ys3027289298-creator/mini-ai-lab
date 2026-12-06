
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decide,
  calibrate,
  resolveExclusive,
  resolveMutexGroups,
  perClassThreshold,
  classWeights,
  reviewCost,
  pickThreshold,
  expectedLossCurve,
  perClassThresholds,
  fbetaThreshold,
  replayBatch,
  numericTolerance,
  partitionTolerance,
  threeNumbersCheck,
  strategyComparison,
} from '../src/classify.mjs';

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

// ---- 类加权 ----
test('权重等于总样本数除以类别数乘该类样本数', () => {
  // N=1000, K=2：多数类 950 -> 1000/(2*950)，少数类 50 -> 1000/(2*50)
  const w = classWeights({ majority: 950, minority: 50 });
  assert.ok(Math.abs(w.majority - 1000 / 1900) < 1e-12);
  assert.ok(Math.abs(w.minority - 10) < 1e-12);
  assert.ok(w.minority > w.majority); // 样本越少权重越大
});
test('零样本类权重为 Infinity，全空输入返回空映射', () => {
  assert.equal(classWeights({ a: 10, b: 0 }).b, Infinity);
  assert.deepEqual(classWeights({}), {});
});

// ---- 复核成本与期望损失 ----
test('人工复核成本按时薪折算', () => {
  // 12 分钟、时薪 300，漏判再乘 3 倍处置代价
  assert.equal(reviewCost({ minutes: 12, hourlyRate: 300 }), 60);
  assert.equal(reviewCost({ minutes: 12, hourlyRate: 300, multiplier: 3 }), 180);
});
const curve = [
  { threshold: 0.2, tp: 95, fp: 60, fn: 5, tn: 40 },
  { threshold: 0.5, tp: 60, fp: 30, fn: 40, tn: 70 },
  { threshold: 0.8, tp: 50, fp: 5, fn: 50, tn: 95 },
];
test('漏判代价高时选低阈值（偏向少数类召回）', () => {
  // 安全类：漏一条代价 30，误报代价 6
  const pick = pickThreshold(curve, { miss: 30, falseAlarm: 6 });
  assert.equal(pick.threshold, 0.2);
});
test('误报代价高时选高阈值（偏向精确率）', () => {
  // 资金类：误报代价高
  const pick = pickThreshold(curve, { miss: 6, falseAlarm: 30 });
  assert.equal(pick.threshold, 0.8);
});
test('损失曲线逐点给出期望损失', () => {
  const out = expectedLossCurve(curve, { miss: 30, falseAlarm: 6 });
  assert.equal(out.length, 3);
  assert.ok(out[0].loss < out[2].loss);
});
test('空候选返回 null', () => {
  assert.equal(pickThreshold([], { miss: 1, falseAlarm: 1 }), null);
});
test('单类阈值按各类代价分别确定', () => {
  const out = perClassThresholds(
    { funds: curve, safety: curve },
    { funds: { miss: 6, falseAlarm: 30 }, safety: { miss: 30, falseAlarm: 6 } },
  );
  assert.equal(out.funds, 0.8);
  assert.equal(out.safety, 0.2);
});
test('Fβ 折中点：beta 小偏精确率，beta 大偏召回率', () => {
  assert.equal(fbetaThreshold(curve, 0.5).threshold, 0.8);
  assert.equal(fbetaThreshold(curve, 2).threshold, 0.2);
});

// ---- 单类阈值接入判定 ----
test('单类阈值让低分少数类也能判出', () => {
  // 统一阈值 0.5 时 minority(0.35) 永远输给 majority；单类阈值 0.3 即可判出
  const r = decide(
    { majority: 0.6, minority: 0.35 },
    { thresholds: { majority: 0.5, minority: 0.3 } },
  );
  assert.equal(r.labels[0], 'majority'); // 单标签仍取过线者中最高分
  const r2 = decide(
    { majority: 0.45, minority: 0.35 },
    { thresholds: { majority: 0.5, minority: 0.3 } },
  );
  assert.deepEqual(r2.labels, ['minority']);
});

// ---- 多标签与互斥组 ----
test('多标签阈值整体下调，边界分能过线', () => {
  // 0.5 * 0.85 = 0.425：0.45 在单标签下拒识，多标签下可过
  assert.equal(decide({ a: 0.45 }).reason, 'low_confidence');
  const r = decide({ a: 0.9, b: 0.45 }, { multiLabel: true });
  assert.deepEqual(r.labels, ['a', 'b']);
});
test('互斥组内只取分数最高的', () => {
  const r = decide(
    { a: 0.9, b: 0.8, c: 0.7 },
    { multiLabel: true, mutexGroups: [['a', 'b']] },
  );
  assert.deepEqual(r.labels, ['a', 'c']);
});
test('不同互斥组互不影响，组内按分数裁决', () => {
  const labels = resolveMutexGroups(
    ['x', 'y', 'z'],
    { x: 0.6, y: 0.9, z: 0.8 },
    [['x', 'y'], ['z']],
  );
  assert.deepEqual(labels, ['y', 'z']);
});

// ---- 两条路对照 ----
test('默认推荐后处理调阈值：零训练成本、灵活性高', () => {
  const cmp = strategyComparison({ retrainCost: 10, posthocCost: 1, adjustments: 4 });
  assert.equal(cmp.recommend, 'posthoc_threshold');
  assert.equal(cmp.options[0].flexibility, 'low');
  assert.equal(cmp.options[1].flexibility, 'high');
});
test('重训极便宜时可推荐加权训练', () => {
  const cmp = strategyComparison({ retrainCost: 1, posthocCost: 10, adjustments: 4 });
  assert.equal(cmp.recommend, 'weighted_training');
});

// ---- 两成容差 ----
test('数值结论相对误差不超过两成', () => {
  const ok = numericTolerance({ w: 9.5, t: 0.41 }, { w: 10, t: 0.5 });
  assert.equal(ok.perItem.w.ok, true); // 5%
  assert.equal(ok.perItem.t.ok, true); // 18%
  assert.equal(ok.ok, true);
});
test('相对误差超过两成判失败', () => {
  const r = numericTolerance({ t: 0.39 }, { t: 0.5 }); // 22%
  assert.equal(r.ok, false);
});
test('互斥组划分按成对分歧比例衡量', () => {
  // 参考组 [a,b],[c,d]；估计组 [a],[b],[c,d]，共 6 对，分歧 1 对 (a,b) -> 1/6
  const r = partitionTolerance([['a'], ['b'], ['c', 'd']], [['a', 'b'], ['c', 'd']]);
  assert.ok(Math.abs(r.relErr - 1 / 6) < 1e-12);
  assert.equal(r.ok, true);
});
test('三个结论合校，任一超差则整体失败', () => {
  const ref = { weights: { a: 10 }, thresholds: { a: 0.5 }, groups: [['a', 'b']] };
  const good = { weights: { a: 9.5 }, thresholds: { a: 0.45 }, groups: [['a', 'b']] };
  assert.equal(threeNumbersCheck(good, ref).ok, true);
  const bad = { ...good, thresholds: { a: 0.2 } }; // 60% 误差
  assert.equal(threeNumbersCheck(bad, ref).ok, false);
});

// ---- 可复现 ----
test('同一批样本重放两次分类结果一致', () => {
  const batch = [{ a: 0.9, b: 0.2 }, { a: 0.4, b: 0.7 }, { a: 0.05 }];
  const opts = { multiLabel: true, thresholds: { a: 0.3, b: 0.6 }, mutexGroups: [['a', 'b']] };
  const r = replayBatch(batch, opts);
  assert.equal(r.ok, true);
  assert.deepEqual(r.first, r.second);
});
test('确定性：重复跑 100 次输出字节级相同', () => {
  const scores = { a: 0.55, b: 0.55, c: 0.5 };
  const ref = JSON.stringify(decide(scores, { multiLabel: true, mutexGroups: [['a', 'b']] }));
  for (let i = 0; i < 100; i++) {
    assert.equal(JSON.stringify(decide(scores, { multiLabel: true, mutexGroups: [['a', 'b']] })), ref);
  }
});
