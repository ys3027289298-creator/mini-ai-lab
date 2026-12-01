import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noise, decompose, maxTopK, curve, highGainShare, headroom } from '../src/recall.mjs';

// 复盘里的四个配置：neither=评测切分+top_k10(0.82)，onlyA=线上切分(0.72)，
// onlyB=top_k5(0.70)，both=线上切分+top_k5=线上(0.60)
const RUNS = { neither: 0.82, onlyA: 0.72, onlyB: 0.7, both: 0.6 };

test('噪声按样本数平方根倒数估', () => {
  assert.ok(Math.abs(noise(100) - 0.05) < 1e-12);
});
test('噪声随样本数增大而减小', () => {
  assert.ok(noise(400) < noise(100));
});
test('零样本噪声为 0', () => {
  assert.equal(noise(0), 0);
});

test('分解摊出 top_k 十二个点、切分十个点', () => {
  const r = decompose(RUNS, 'chunk', 'top_k');
  const byName = Object.fromEntries(r.factors.map((f) => [f.factor, f.contribution]));
  assert.ok(Math.abs(byName.top_k - -0.12) < 1e-12);
  assert.ok(Math.abs(byName.chunk - -0.1) < 1e-12);
});
test('贡献之和等于总差值，残差为零', () => {
  const r = decompose(RUNS, 'chunk', 'top_k');
  assert.ok(Math.abs(r.total - -0.22) < 1e-12);
  assert.equal(r.residual, 0);
});test('分解与因子声明顺序无关', () => {
  const a = decompose(RUNS, 'chunk', 'top_k');
  // 交换声明顺序时 onlyA/onlyB 也随因子一起交换，同一组事实应得到同一组贡献
  const swapped = { neither: RUNS.neither, onlyA: RUNS.onlyB, onlyB: RUNS.onlyA, both: RUNS.both };
  const b = decompose(swapped, 'top_k', 'chunk');
  const pick = (r, name) => r.factors.find((f) => f.factor === name).contribution;
  assert.ok(Math.abs(pick(a, 'top_k') - pick(b, 'top_k')) < 1e-12);
  assert.ok(Math.abs(pick(a, 'chunk') - pick(b, 'chunk')) < 1e-12);
});
test('同一份评测跑两次给同一组分解', () => {
  assert.deepEqual(decompose(RUNS, 'chunk', 'top_k'), decompose(RUNS, 'chunk', 'top_k'));
});
test('有交互的因子按两条切换路径取均值', () => {
  // 先走 A 掉 0.1，后走 A 掉 0.3，均值 -0.2
  const r = decompose({ neither: 1, onlyA: 0.9, onlyB: 0.7, both: 0.4 }, 'A', 'B');
  const a = r.factors.find((f) => f.factor === 'A').contribution;
  assert.ok(Math.abs(a - -0.2) < 1e-12);
});

test('预算余量够把 top_k 从五提到八', () => {
  // 余量 80ms、每档 25ms：floor(80/25)=3 档，120+3*25=195，剩 5ms
  const r = maxTopK({ currentTopK: 5, currentLatency: 120, budget: 200, perStepLatency: 25 });
  assert.equal(r.maxTopK, 8);
  assert.equal(r.extraSteps, 3);
  assert.equal(r.usedLatency, 195);
  assert.equal(r.slackMs, 5);
});
test('余量不足一档则不提', () => {
  const r = maxTopK({ currentTopK: 5, currentLatency: 195, budget: 200, perStepLatency: 30 });
  assert.equal(r.maxTopK, 5);
  assert.equal(r.extraSteps, 0);
});
test('已超预算时不加档', () => {
  const r = maxTopK({ currentTopK: 5, currentLatency: 210, budget: 200, perStepLatency: 30 });
  assert.equal(r.maxTopK, 5);
  assert.ok(r.headroomMs < 0);
});

test('曲线给出每档召回、噪声与相邻档差值', () => {
  const rows = curve({
    5: [1, 0, 1, 0],
    10: [1, 1, 1, 0],
  });
  assert.equal(rows[0].topK, 5);
  assert.equal(rows[0].recall, 0.5);
  assert.equal(rows[1].deltaFromPrev, 0.25);
});
test('差值小于噪声区间判为白提', () => {
  // 100 个样本只多救回 1 个，差值 0.01，噪声约 0.049，区间 ±0.096
  const low = Array(100).fill(0);
  const high = Array(100).fill(0);
  high[0] = 1;
  const rows = curve({ 5: low, 10: high });
  assert.equal(rows[1].worthIt, false);
});
test('差值大过噪声区间判为有效', () => {
  const low = [0, 0, 0, 0];
  const high = [1, 1, 1, 1];
  const rows = curve({ 5: low, 10: high });
  assert.equal(rows[1].worthIt, true);
});
test('首档没有上一档，默认有效', () => {
  const rows = curve({ 5: [1, 0] });
  assert.equal(rows[0].worthIt, true);
});

test('高收益查询占比超过三成才建议提 top_k', () => {
  // 4 个查询里 2 个被救回，占比 0.5
  const r = highGainShare([0, 0, 1, 0], [1, 1, 1, 0]);
  assert.equal(r.share, 0.5);
  assert.equal(r.shouldRaise, true);
});
test('占比不足三成不建议提', () => {
  const r = highGainShare([0, 1, 1, 1], [1, 1, 1, 1]);
  assert.equal(r.share, 0.25);
  assert.equal(r.shouldRaise, false);
});
test('天生只有一个正确片段的查询不算高收益', () => {
  // 两档都命中，无改善
  const r = highGainShare([1, 1], [1, 1]);
  assert.equal(r.share, 0);
  assert.equal(r.highGainQueries, 0);
});

test('理论上限与当前配置的差值即损失', () => {
  const r = headroom([1, 0, 1, 0], [1, 1, 1, 1]);
  assert.equal(r.absoluteRecall, 0.5);
  assert.equal(r.ceilingRecall, 1);
  assert.equal(r.loss, 0.5);
});
test('已达上限时损失为零', () => {
  const r = headroom([1, 1], [1, 1]);
  assert.equal(r.loss, 0);
});
