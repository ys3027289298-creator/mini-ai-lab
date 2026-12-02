import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  runGapAnalysis,
  buildWorld,
  makeStubModel,
  quotaPlan,
  renderMarkdown,
} from '../src/evalgap.mjs';
import { scoreCases } from '../../eval/src/eval.mjs';

test('端到端锚点分数复现事故复盘 0.89/0.79/0.73/0.71', () => {
  const r = runGapAnalysis();
  assert.equal(r.anchors.rawFixedSingle.score, 0.89);
  assert.equal(r.anchors.rawFixedSingle.correct, 356);
  assert.equal(r.anchors.leakageControlledSingle.score, 0.79);
  assert.equal(r.anchors.leakageControlledSingle.correct, 158);
  assert.equal(r.anchors.multiTurnWithContext.score, 0.73);
  assert.equal(r.anchors.multiTurnWithContext.correct, 219);
  assert.equal(r.anchors.onlineSample.score, 0.71);
  assert.equal(r.anchors.onlineSample.correct, 284);
  assert.equal(r.anchors.multiTurnWithoutContext.score, 0.4);
});

test('分解差值 10/6/2pp，和等于总差 18pp 且闭环', () => {
  const d = runGapAnalysis().decomposition;
  assert.equal(d.items[0].factor, 'leakage_controlled_clean_single');
  assert.ok(Math.abs(d.items[0].delta - 0.1) < 1e-9);
  assert.ok(Math.abs(d.items[1].delta - 0.06) < 1e-9);
  assert.ok(Math.abs(d.items[2].delta - 0.02) < 1e-9);
  assert.ok(Math.abs(d.sumDeltas - 0.18) < 1e-9);
  assert.ok(Math.abs(d.totalGap - 0.18) < 1e-9);
  assert.equal(d.closureError, 0);
  assert.equal(d.closed, true);
});

test('泄漏检测：主集 200 逐字全中、干净集零误报；探针近重复 40/40', () => {
  const l = runGapAnalysis().leakage;
  assert.equal(l.main.exactCount, 200);
  assert.equal(l.main.nearCount, 0);
  assert.equal(l.main.flaggedCount, 200);
  assert.equal(l.main.leakRate, 0.5);
  assert.equal(l.main.cleanN, 200);
  assert.ok(l.main.cleanMaxNearScore < 0.8);
  assert.equal(l.probe.exactCaught, 10);
  assert.equal(l.probe.nearCaught, 40);
  assert.equal(l.probe.falsePositives, 0);
});

test('多轮机制：指代层带上下文 0.66、剥上下文 0；自包含层 0.80', () => {
  const m = runGapAnalysis().mechanism;
  assert.equal(m.mtSelfScore, 0.8);
  assert.equal(m.mtCorefWithContextScore, 0.66);
  assert.equal(m.mtCorefWithoutContextScore, 0);
  assert.equal(m.mtOverallWithoutContext, 0.4);
});

test('线上抽样分层计数与总分一致', () => {
  const s = runGapAnalysis().onlineByStratum;
  assert.deepEqual(
    [s.o_self.correct + s.o_coref.correct + s.o_noise.correct,
     s.o_self.n + s.o_coref.n + s.o_noise.n],
    [284, 400],
  );
});

test('样本量下限 n=9604 且满足平方律', () => {
  const s = runGapAnalysis().sampleSize;
  assert.equal(s.headline.n, 9604);
  const byDelta = new Map(s.squareLawTable.map((x) => [x.delta, x.n]));
  assert.equal(byDelta.get(0.05), 385);
  assert.equal(byDelta.get(0.02), 2401);
  assert.ok(Math.abs(byDelta.get(0.005) - 38415) <= 1);
  // δ 减半 → n 约变 4 倍
  const ratio = byDelta.get(0.005) / byDelta.get(0.01);
  assert.ok(ratio > 3.9 && ratio < 4.1);
  assert.ok(s.twoProportionAB_p73_p74.nPerArm > 30000);
  assert.ok(s.twoProportionAB_conservative_p50.nPerArm >= 39000);
});

test('两种评测方式排序：小样本选 fixed，达到样本下限选 fresh', () => {
  const r = runGapAnalysis();
  assert.equal(r.modeComparison.incidentN400.choice, 'fixed');
  assert.equal(r.modeComparison.recommendedN9604.choice, 'fresh');
  const fixed9604 = r.modeComparison.recommendedN9604.modes.find((m) => m.name === 'fixed');
  const fresh9604 = r.modeComparison.recommendedN9604.modes.find((m) => m.name === 'fresh');
  assert.ok(fixed9604.meanBias > 0.03, '固定集应有过拟合正偏差');
  assert.ok(fresh9604.comparabilityLoss < 0.01);
});

test('同一份评测跑两次：完整报告 deepEqual（确定性硬要求）', () => {
  const a = runGapAnalysis();
  const b = runGapAnalysis();
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test('Markdown 报告包含三个结论的关键数字', () => {
  const md = renderMarkdown(runGapAnalysis());
  for (const token of ['89.0%', '79.0%', '73.0%', '71.0%', '10.0', '6.0', '9604', '40/40', '10/10', 'fresh']) {
    assert.ok(md.includes(token), `报告应包含 ${token}`);
  }
});

test('世界与桩模型可独立重建，逐例对错序列两次一致', () => {
  const w1 = buildWorld();
  const w2 = buildWorld();
  assert.deepEqual(w1.train.map((x) => x.id), w2.train.map((x) => x.id));
  const r1 = scoreCases(w1.onlineSample, makeStubModel(w1));
  const r2 = scoreCases(w2.onlineSample, makeStubModel(w2));
  assert.equal(r1.score, 0.71);
  assert.deepEqual(r1.results.map((x) => x.correct), r2.results.map((x) => x.correct));
});

test('quotaPlan 精确给出 k 个对位置且均匀散布', () => {
  assert.equal(quotaPlan(200, 158).filter(Boolean).length, 158);
  assert.equal(quotaPlan(10, 10).every(Boolean), true);
  assert.equal(quotaPlan(10, 0).some(Boolean), false);
  const p = quotaPlan(100, 10);
  const idx = p.map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
  assert.deepEqual(idx, [0, 10, 20, 30, 40, 50, 60, 70, 80, 90]);
});
