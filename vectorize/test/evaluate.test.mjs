import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, report, buildCorpus, normSpread } from '../eval/evaluate.mjs';

const result = evaluate();

test('修复实现前 10 召回为 100%', () => {
  assert.equal(result.recall.fixed.k10, 1);
});
test('事故实现前 10 召回明显下降', () => {
  assert.ok(result.recall.legacyDot.k10 < result.recall.fixed.k10);
  assert.ok(result.drop.k10.relative >= 0.2, `相对掉幅 ${result.drop.k10.relative}`);
});
test('只改归一化时余弦不受影响', () => {
  // 余弦对整体缩放不敏感：只把归一化写错时召回不变，问题被掩盖
  assert.equal(result.recall.normBugOnly.k10, result.recall.fixed.k10);
});
test('修复后模长恒为一', () => {
  assert.ok(Math.abs(result.norms.fixed.min - 1) < 1e-9);
  assert.ok(Math.abs(result.norms.fixed.max - 1) < 1e-9);
});
test('事故实现下模长不等于一', () => {
  assert.ok(result.norms.legacyDot.max > 1.5);
});
test('裸点积分数越界，余弦不会', () => {
  assert.ok(result.maxScores.legacyDot > 1);
  assert.ok(result.maxScores.fixed <= 1);
  assert.ok(result.overshoot > 0);
});
test('“搜什么都是那几条”：事故下前 5 被少数长文档占据', () => {
  const fixed = result.topSummary.fixed;
  const buggy = result.topSummary.legacyDot;
  assert.ok(buggy.longShare > fixed.longShare);
  assert.ok(buggy.distinctDocs <= fixed.distinctDocs);
});
test('归一化错位后模长随原始模长反向变化', () => {
  const s = normSpread([0.01, 0.1, 1, 10, 100]);
  assert.deepEqual(s.fixedRange, [1, 1]);
  assert.ok(s.buggyOrders >= 4);
});
test('评估结果可复现（无随机）', () => {
  const again = evaluate();
  assert.deepEqual(again.recall, result.recall);
  assert.deepEqual(again.norms, result.norms);
});
test('报告包含关键数字', () => {
  const text = report(result);
  assert.ok(text.includes('30.00%'));
  assert.ok(text.includes('召回率'));
});
test('语料规模固定', () => {
  const { docs, queries } = buildCorpus();
  assert.ok(docs.length > 0);
  assert.ok(queries.length > 0);
});
