
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  locateField, confusableCandidates, checkTotals, reRecognizeAmount,
  inRange, reviewThreshold, auditLag, samplingCoverage,
  buildConfirmation, editRate, orderBySeq,
} from '../src/invoice.mjs';

const block = (x, y, text, height = 20) => ({ x, y, text, height });

test('关键词右侧取值', () => {
  const r = locateField([block(0, 10, '价税合计'), block(120, 10, '¥128.50')]);
  assert.equal(r.found, true);
  assert.equal(r.value, 128.5);
  assert.equal(r.log[0].path, 'keyword');
});

test('关键词下方取值：金额在中间偏下的版式', () => {
  const r = locateField([block(0, 10, '合计金额'), block(0, 60, '300.00')]);
  assert.equal(r.found, true);
  assert.equal(r.direction, 'below');
  assert.equal(r.value, 300);
});

test('找不到关键词回退固定位置并显式记日志', () => {
  const region = { x: 0, y: 0, width: 50, height: 20 };
  const r = locateField([block(0, 0, '发票号码 12345')], { fallbackRegion: region });
  assert.equal(r.fallback, true);
  assert.equal(r.log[0].path, 'position_fallback');
  assert.deepEqual(r.log[0].region, region);
});

test('关键词表覆盖票种：合计也能命中', () => {
  const r = locateField([block(0, 0, '合计'), block(80, 0, '99.9')]);
  assert.equal(r.keyword, '合计');
  assert.equal(r.value, 99.9);
});

test('千分位金额能解析', () => {
  const r = locateField([block(0, 0, '总金额'), block(80, 0, '1,234.56')]);
  assert.equal(r.value, 1234.56);
});

test('8 和 3 互为候选', () => {
  const c = confusableCandidates('183');
  assert.ok(c.some((x) => x.from === '8' && x.to === '3'));
  assert.ok(c.some((x) => x.from === '3' && x.to === '8'));
});

test('5 和 6 互为候选', () => {
  const c = confusableCandidates('56');
  assert.equal(c.length, 2);
});

test('0 和 8 混淆', () => {
  assert.ok(confusableCandidates('108').some((x) => x.from === '0' && x.to === '8'));
});

test('低位改动排在高位前面', () => {
  const c = confusableCandidates('888');
  assert.ok(c[0].at >= c[c.length - 1].at);
});

test('总额等于明细之和', () => {
  assert.equal(checkTotals(100, [30, 20, 50]).ok, true);
});

test('总额对不上返回差额', () => {
  const r = checkTotals(101, [30, 20, 50]);
  assert.equal(r.ok, false);
  assert.equal(r.diff, 1);
});

test('浮点误差容忍', () => {
  assert.equal(checkTotals(0.3, [0.1, 0.2]).ok, true);
});

test('重识金额行：8 误识别成 3 被约束纠正', () => {
  // 真实应为 180，识别成 130，明细之和是 180
  const r = reRecognizeAmount('130', [100, 80]);
  assert.equal(r.corrected, true);
  assert.equal(r.value, 180);
});

test('没有候选能配平则转人工', () => {
  const r = reRecognizeAmount('999', [100, 80]);
  assert.equal(r.corrected, false);
  assert.equal(r.reason, 'no_candidate_balances');
});

test('量级区间内通过', () => {
  assert.equal(inRange(500, { min: 1, max: 10000 }).ok, true);
});

test('超出区间要人工复核', () => {
  assert.equal(inRange(999999, { min: 1, max: 10000 }).ok, false);
});

test('复核代价：漏检损失高于复核成本才拦下', () => {
  const t = reviewThreshold({ reviewCost: 10, missCost: 1000 });
  assert.equal(t.shouldReview(0.05), true);   // 期望损失 50 > 10
  assert.equal(t.shouldReview(0.001), false); // 期望损失 1 < 10
});

test('容忍度收紧后更多单据进复核', () => {
  const t = reviewThreshold({ reviewCost: 10, missCost: 1000, tolerance: 20 });
  assert.equal(t.shouldReview(0.001), true); // 期望损失 1*20=20 > 10
});

test('月末抽查的滞后以天计', () => {
  const r = auditLag('2026-11-01', '2026-11-30');
  assert.equal(r.days, 29);
  assert.equal(r.caughtAfterPay, true);
});

test('抽查覆盖率给出漏掉的数量', () => {
  const r = samplingCoverage(10, 100);
  assert.equal(r.ratio, 0.1);
  assert.equal(r.missed, 90);
});

test('确认留痕：未改动不算重训样本', () => {
  const r = buildConfirmation({ imageId: 'i1', recognized: 100, confirmed: 100, reviewer: 'a' });
  assert.equal(r.edited, false);
  assert.equal(r.retrainSample, false);
});

test('确认留痕：改过的单据标记为重训样本', () => {
  const r = buildConfirmation({ imageId: 'i2', recognized: 130, confirmed: 180, reviewer: 'b' });
  assert.equal(r.edited, true);
  assert.equal(r.retrainSample, true);
});

test('修改率超阈值触发重训', () => {
  const recs = [
    { edited: false }, { edited: true }, { edited: false },
  ];
  const r = editRate(recs, { retrainThreshold: 0.2 });
  assert.equal(r.rate, 1 / 3);
  assert.equal(r.retrain, true);
});

test('没有记录时修改率为零且不重训', () => {
  assert.deepEqual(editRate([]), { rate: 0, edited: 0, total: 0, retrain: false });
});

test('并发回填按上传序号而不是完成时间', () => {
  const r = orderBySeq([{ seq: 2 }, { seq: 0 }, { seq: 1 }]);
  assert.deepEqual(r.ordered.map((x) => x.seq), [0, 1, 2]);
});

test('缺失序号要报出来，防止静默错行', () => {
  const r = orderBySeq([{ seq: 0 }, { seq: 2 }]);
  assert.deepEqual(r.missing, [1]);
});
