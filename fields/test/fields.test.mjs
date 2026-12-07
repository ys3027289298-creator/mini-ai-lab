
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SCENARIOS, normalizeValue, extractFields, buildFieldSummary,
  fieldMatches, matchFieldItems, evaluateFields,
} from '../src/fields.mjs';
import { FIELD_CASES } from '../data/field-cases.mjs';

test('两个业务场景都定义了字段清单', () => {
  assert.ok(SCENARIOS.medical.fields.some((f) => f.key === 'allergy'));
  assert.ok(SCENARIOS.service.fields.some((f) => f.key === 'request'));
  assert.ok(SCENARIOS.service.fields.some((f) => f.key === 'promise'));
});

test('归一化去空白标点并小写', () => {
  assert.equal(normalizeValue(' 青霉素，AbC！'), '青霉素abc');
});

test('医疗：抽出阳性过敏史并带轮次', () => {
  const r = extractFields([{ round: 1, role: 'user', text: '我对青霉素过敏。' }], 'medical');
  const a = r.items.find((i) => i.field === 'allergy');
  assert.ok(a);
  assert.equal(a.value, '青霉素');
  assert.equal(a.negated, false);
  assert.deepEqual(a.rounds, [1]);
});

test('医疗：否定过敏记为 negated，不产出阳性事实', () => {
  const r = extractFields([{ round: 1, text: '我没有药物过敏史。' }], 'medical');
  const allergies = r.items.filter((i) => i.field === 'allergy');
  assert.equal(allergies.length, 1);
  assert.equal(allergies[0].negated, true);
  assert.equal(allergies[0].value, '无');
});

test('医疗：海鲜不过敏识别为否定', () => {
  const r = extractFields([{ round: 2, text: '我吃海鲜不过敏。' }], 'medical');
  const a = r.items.find((i) => i.field === 'allergy' && i.value === '海鲜');
  assert.ok(a);
  assert.equal(a.negated, true);
});

test('医疗：血压血糖心率数值带单位规范化', () => {
  const r = buildFieldSummary([{ round: 5, text: '血压138/86mmHg，空腹血糖7.2mmol/L，心率92次/分。' }], 'medical');
  assert.ok(r.text.includes('血压 138/86mmHg'));
  assert.ok(r.text.includes('空腹血糖 7.2mmol/L'));
  assert.ok(r.text.includes('心率 92次/分'));
  assert.ok(r.text.includes('关键数值：血压 138/86mmHg（第5轮）'));
  assert.deepEqual(r.refs, [5]);
});

test('医疗：过敏举例句里的药不算在用，用法分句判定', () => {
  const r = extractFields([{ round: 1, text: '我对青霉素过敏，以前吃阿莫西林起过皮疹。' }], 'medical');
  const meds = r.items.filter((i) => i.field === 'medication').map((i) => i.value);
  assert.deepEqual(meds, ['阿莫西林']);
  assert.ok(r.items.some((i) => i.field === 'allergy' && i.value === '青霉素'));
  assert.ok(r.items.some((i) => i.field === 'symptom' && i.value === '皮疹'));
});

test('医疗：在用降压药与剂量进入用药字段', () => {
  const r = extractFields([{ round: 7, text: '我有高血压三年了，一直在吃硝苯地平，每次5mg。' }], 'medical');
  assert.ok(r.items.some((i) => i.field === 'condition' && i.value === '高血压'));
  const med = r.items.find((i) => i.field === 'medication' && i.value === '硝苯地平');
  assert.ok(med);
  assert.ok(med.detail.includes('5mg'));
});

test('客服：诉求/承诺/订单号齐备且承诺规范化', () => {
  const turns = [
    { round: 1, role: 'user', text: '我要退款，订单号是 ORD20261208001。' },
    { round: 2, role: 'assistant', text: '退款会在48小时内到账。' },
  ];
  const s = buildFieldSummary(turns, 'service');
  assert.ok(s.text.includes('诉求：退款（第1、2轮）'));
  assert.ok(s.text.includes('订单号：ORD20261208001（第1轮）'));
  assert.ok(s.text.includes('承诺：48小时内到账（第2轮）'));
  assert.deepEqual(s.refs, [1, 2]);
});

test('客服：明天发货与今天内回复时限', () => {
  const r = extractFields([
    { round: 4, role: 'assistant', text: '仓库明天安排发货。' },
    { round: 2, role: 'assistant', text: '我们会在今天内给您回复确认。' },
  ], 'service');
  const promises = r.items.filter((i) => i.field === 'promise').map((i) => i.value);
  assert.ok(promises.includes('明天发货'));
  assert.ok(promises.includes('今天内回复'));
});

test('客服：裸长数字单号不与 ORD 前缀重复出条', () => {
  const r = extractFields([{ round: 1, text: '单号 880123456789 到哪了？' }], 'service');
  const orders = r.items.filter((i) => i.field === 'order');
  assert.equal(orders.length, 1);
  assert.equal(orders[0].value, '880123456789');
});

test('打断轮的半截话不进字段摘要', () => {
  const turns = [
    { round: 1, text: '我要退款。' },
    { round: 2, interrupted: true, complete: false, text: '好的，我帮您退款，您的订单是……' },
  ];
  const r = extractFields(turns, 'service');
  assert.equal(r.items.every((i) => !i.rounds.includes(2)), true);
});

test('同一事实跨轮重复合并出处', () => {
  const r = extractFields([
    { round: 1, text: '我对青霉素过敏。' },
    { round: 2, text: '青霉素过敏史我知道了。' },
  ], 'medical');
  const a = r.items.filter((i) => i.field === 'allergy' && i.value === '青霉素');
  assert.equal(a.length, 1);
  assert.deepEqual(a[0].rounds, [1, 2]);
});

test('fieldMatches 支持包含与数字一致', () => {
  assert.equal(fieldMatches({ field: 'number', value: '血压 138/86mmHg' }, { field: 'number', value: '血压 138/86mmHg' }), true);
  assert.equal(fieldMatches({ field: 'allergy', value: '青霉素' }, { field: 'allergy', value: '青霉素', negated: false }), true);
  assert.equal(fieldMatches({ field: 'allergy', value: '青霉素', negated: true }, { field: 'allergy', value: '青霉素' }), false);
  assert.equal(fieldMatches({ field: 'request', value: '退款' }, { field: 'promise', value: '退款' }), false);
});

test('matchFieldItems 统计 TP/FP/FN', () => {
  const pred = [{ field: 'request', value: '退款' }, { field: 'request', value: '投诉' }];
  const gold = [{ field: 'request', value: '退款' }, { field: 'request', value: '退货' }];
  const m = matchFieldItems(pred, gold);
  assert.equal(m.tp, 1);
  assert.equal(m.fp, 1);
  assert.equal(m.fn, 1);
});

// 验收线 2：标注语料上字段误差不得超过两成
test('验收：12 条标注用例的摘要字段误差 ≤ 20%', () => {
  const report = evaluateFields(FIELD_CASES);
  assert.ok(report.errorRate <= 0.2, `字段误差 ${report.errorRate}`);
  assert.ok(report.recall >= 0.8, `召回 ${report.recall}`);
});
