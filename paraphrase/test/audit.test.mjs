
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ratio,
  defectRate,
  summarizeCategories,
  buildBatch,
  roundsNeeded,
  validationCoverage,
  auditSnapshot,
} from '../src/audit.mjs';

// ---------- 审核台账：500 抽审、87 不合格、三类问题 ----------

test('不合格率就是 87 除以 500', () => {
  assert.equal(defectRate(500, 87), 0.174);
  assert.equal(ratio(87, 500), 0.174);
});

test('空批次不算出 NaN', () => {
  assert.equal(defectRate(0, 0), 0);
  assert.equal(ratio(1, 0), 0);
});

test('三类问题 51+22+14 合计 87，占比各自可算', () => {
  const s = summarizeCategories({
    lost_information: 51, // 改丢信息（数字模糊化是最常见子类）
    over_edited: 22, // 改动过大
    factual_error: 14, // 改出事实错误（否定被改没）
  });
  assert.equal(s.total, 87);
  assert.equal(s.categories[0].key, 'lost_information');
  assert.equal(s.categories[0].count, 51);
  assert.ok(Math.abs(s.categories[0].share - 51 / 87) < 1e-12);
  assert.ok(Math.abs(s.categories[1].share - 22 / 87) < 1e-12);
  assert.ok(Math.abs(s.categories[2].share - 14 / 87) < 1e-12);
});

test('分类也支持数组入参', () => {
  const s = summarizeCategories([
    { key: 'a', count: 3 },
    { key: 'b', count: 1 },
  ]);
  assert.equal(s.total, 4);
  assert.equal(s.categories[1].share, 0.25);
});

test('台账快照把数字、分类、覆盖率一次算齐且台账平衡', () => {
  const snap = auditSnapshot({
    sampled: 500,
    invalid: 87,
    categories: { lost_information: 51, over_edited: 22, factual_error: 14 },
    automatedChecks: ['numbers'], // 上线时只覆盖三条里的第一条
    requiredChecks: ['numbers', 'similarity', 'negation'],
  });
  assert.equal(snap.defectRate, 0.174);
  assert.equal(snap.categoryTotal, 87);
  assert.equal(snap.ledgerBalanced, true);
  assert.equal(snap.coverage.covered, 1);
  assert.equal(snap.coverage.required, 3);
  assert.ok(Math.abs(snap.coverage.ratio - 1 / 3) < 1e-12);
  assert.equal(snap.coverage.percent, 33);
  assert.equal(snap.coverage.cheng, 3); // 1/3 按十分位取整就是“三成”
});

test('分类合计与不合格条数对不上时 ledgerBalanced 为 false', () => {
  const snap = auditSnapshot({
    sampled: 500,
    invalid: 87,
    categories: { a: 50, b: 20 },
    automatedChecks: [],
    requiredChecks: ['numbers', 'similarity', 'negation'],
  });
  assert.equal(snap.categoryTotal, 70);
  assert.equal(snap.ledgerBalanced, false);
});

// ---------- 定时抽样批次：抽多少由批次大小定，小批发现慢 ----------

test('批次大小决定抽取条数', () => {
  const records = Array.from({ length: 100 }, (_, i) => ({ id: i }));
  const batch = buildBatch(records, 10);
  assert.equal(batch.size, 10);
  assert.equal(batch.records.length, 10);
  assert.deepEqual(batch.records.map((r) => r.id), batch.indices);
});

test('批次大小不小于记录数时整批取全', () => {
  const records = [1, 2, 3];
  const batch = buildBatch(records, 10);
  assert.equal(batch.size, 3);
  assert.deepEqual(batch.indices, [0, 1, 2]);
});

test('批次大小为 0 返回空批', () => {
  assert.deepEqual(buildBatch([1, 2, 3], 0).records, []);
});

test('等距抽样覆盖首尾附近且确定性可重放', () => {
  const records = Array.from({ length: 10 }, (_, i) => i);
  const first = buildBatch(records, 3);
  const second = buildBatch(records, 3);
  assert.deepEqual(first.indices, [0, 3, 6]);
  assert.deepEqual(first.indices, second.indices);
  assert.ok(first.indices[0] === 0);
  // 同一批次两次生成必须完全一致（定时任务重放）
  assert.deepEqual(buildBatch(records, 4), buildBatch(records, 4));
});

test('批次越小覆盖全部记录需要的轮次越多，发现得越慢', () => {
  assert.equal(roundsNeeded(500, 50), 10);
  assert.equal(roundsNeeded(500, 30), 17);
  assert.ok(roundsNeeded(500, 10) > roundsNeeded(500, 100));
  assert.equal(roundsNeeded(500, 0), Infinity);
});

// ---------- 自动校验覆盖率 ----------

test('三条校验全部自动化后覆盖率为 100%', () => {
  const c = validationCoverage(['numbers', 'similarity', 'negation'], ['numbers', 'similarity', 'negation']);
  assert.equal(c.ratio, 1);
  assert.equal(c.percent, 100);
  assert.equal(c.cheng, 10);
});

test('一条都没自动化时覆盖率为 0', () => {
  const c = validationCoverage([], ['numbers', 'similarity', 'negation']);
  assert.equal(c.ratio, 0);
  assert.equal(c.cheng, 0);
});

test('要求清单为空时覆盖率按 1 处理', () => {
  assert.equal(validationCoverage([], []).ratio, 1);
});
