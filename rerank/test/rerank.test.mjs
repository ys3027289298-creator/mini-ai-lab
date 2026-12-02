
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sigmoid, normalizeScores, cutByThreshold, diversify, stableSort } from '../src/rerank.mjs';

test('sigmoid 中点为 0.5', () => {
  assert.equal(sigmoid(0), 0.5);
});
test('sigmoid 单调', () => {
  assert.ok(sigmoid(2) > sigmoid(1));
});
test('归一化到 0-1', () => {
  const r = normalizeScores([{ score: 1 }, { score: 3 }]);
  assert.equal(r[0].norm, 0);
  assert.equal(r[1].norm, 1);
});
test('全同分给 0.5', () => {
  assert.equal(normalizeScores([{ score: 2 }, { score: 2 }])[0].norm, 0.5);
});
test('阈值截断', () => {
  const r = cutByThreshold([{ norm: 0.9 }, { norm: 0.1 }], 0.5);
  assert.equal(r.length, 1);
});
test('缺字段按 0 处理', () => {
  assert.equal(cutByThreshold([{}], 0.1).length, 0);
});

test('同源第二条被降权', () => {
  const r = diversify([
    { id: 1, source: 'a', score: 1 },
    { id: 2, source: 'a', score: 0.9 },
    { id: 3, source: 'b', score: 0.8 },
  ]);
  assert.equal(r[0].id, 1);
  assert.equal(r[1].id, 3);
});
test('惩罚系数可调', () => {
  const r = diversify([{ id: 1, source: 'a', score: 1 }, { id: 2, source: 'a', score: 0.9 }], { penalty: 0.1 });
  assert.ok(r[1].score < 0.1);
});

test('同分保持原序', () => {
  const r = stableSort([{ id: 1, score: 1 }, { id: 2, score: 1 }]);
  assert.deepEqual(r.map((x) => x.id), [1, 2]);
});
test('高分在前', () => {
  const r = stableSort([{ id: 1, score: 1 }, { id: 2, score: 9 }]);
  assert.equal(r[0].id, 2);
});
