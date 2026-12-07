
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokens, tf, cosine, trim } from '../src/vectorize.mjs';

test('按非字母数字切', () => {
  assert.deepEqual(tokens('a,b c'), ['a', 'b', 'c']);
});
test('转小写', () => {
  assert.deepEqual(tokens('AB'), ['ab']);
});
test('中文不切碎', () => {
  assert.deepEqual(tokens('你好 世界'), ['你好', '世界']);
});
test('词频相加为一', () => {
  const v = tf('a a b');
  assert.ok(Math.abs(Object.values(v).reduce((x, y) => x + y, 0) - 1) < 1e-9);
});
test('相同文本相似度为一', () => {
  assert.equal(cosine(tf('a b'), tf('a b')).value, 1);
});
test('完全不同为零', () => {
  assert.equal(cosine(tf('a'), tf('b')).value, 0);
});
test('空向量为零', () => {
  assert.equal(cosine({}, { a: 1 }).value, 0);
});
test('相似度不超过一', () => {
  assert.ok(cosine(tf('a a b'), tf('a b b')).value <= 1);
});
test('截断保留高频', () => {
  const r = trim({ a: 3, b: 1, c: 2 }, 2);
  assert.deepEqual(Object.keys(r).sort(), ['a', 'c']);
});
test('维数不超上限', () => {
  assert.equal(Object.keys(trim({ a: 1, b: 2, c: 3 }, 2)).length, 2);
});
