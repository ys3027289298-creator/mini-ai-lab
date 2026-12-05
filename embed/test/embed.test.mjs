
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize, cosine, topK, checkDims } from '../src/embed.mjs';

test('归一化后长度为 1', () => {
  const v = normalize([3, 4]);
  assert.ok(Math.abs(Math.hypot(...v) - 1) < 1e-9);
});
test('零向量归一化仍为零', () => {
  assert.deepEqual(normalize([0, 0]), [0, 0]);
});
test('同向余弦为 1', () => {
  assert.ok(Math.abs(cosine([1, 0], [2, 0]) - 1) < 1e-9);
});
test('正交余弦为 0', () => {
  assert.equal(cosine([1, 0], [0, 1]), 0);
});
test('反向余弦为 -1', () => {
  assert.ok(Math.abs(cosine([1, 0], [-1, 0]) + 1) < 1e-9);
});
test('维度不一致返回 null', () => {
  assert.equal(cosine([1], [1, 2]), null);
});
test('空向量返回 null', () => {
  assert.equal(cosine([], []), null);
});
test('top-k 返回最相似的', () => {
  const items = [
    { id: 'a', vec: [1, 0] },
    { id: 'b', vec: [0, 1] },
    { id: 'c', vec: [0.9, 0.1] },
  ];
  const r = topK([1, 0], items, 2);
  assert.equal(r[0].id, 'a');
  assert.equal(r.length, 2);
});
test('k 超过候选数截断', () => {
  assert.equal(topK([1, 0], [{ vec: [1, 0] }], 5).length, 1);
});
test('空候选返回空', () => {
  assert.deepEqual(topK([1], [], 3), []);
});
test('维度检查通过', () => {
  assert.equal(checkDims([[1, 2], [3, 4]]).ok, true);
});
test('维度混入被检出', () => {
  assert.equal(checkDims([[1, 2], [3, 4, 5]]).ok, false);
});
