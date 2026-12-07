
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { score, normalize, merge, top } from '../src/rescore.mjs';

test('按权重加权', () => {
  assert.equal(score({ a: 2 }, { a: 3 }), 6);
});
test('多项累加', () => {
  assert.equal(score({ a: 1, b: 1 }, { a: 2, b: 3 }), 5);
});
test('缺项按零', () => {
  assert.equal(score({}, { a: 5 }), 0);
});
test('归一后最大是一', () => {
  assert.equal(normalize([{ score: 10 }, { score: 5 }])[0].score, 1);
});
test('全零归一仍为零', () => {
  assert.equal(normalize([{ score: 0 }])[0].score, 0);
});
test('合并同 id 只留一条', () => {
  assert.equal(merge([{ id: 1, score: 1 }], [{ id: 1, score: 5 }]).length, 1);
});
test('合并保留不同 id', () => {
  assert.equal(merge([{ id: 1, score: 1 }], [{ id: 2, score: 1 }]).length, 2);
});
test('取前 n', () => {
  assert.equal(top([{ score: 1 }, { score: 2 }], 1).length, 1);
});
test('同分保持原序', () => {
  const r = top([{ id: 'a', score: 1 }, { id: 'b', score: 1 }], 2);
  assert.deepEqual(r.map((x) => x.id), ['a', 'b']);
});
test('输出不带内部下标', () => {
  assert.equal('i' in top([{ score: 1 }], 1)[0], false);
});
