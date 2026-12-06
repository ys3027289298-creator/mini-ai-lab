
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clamp, unique, fallback, withSource } from '../src/title.mjs';

test('短标题不截断', () => {
  assert.equal(clamp('abc').truncated, false);
});
test('长标题被截断', () => {
  assert.equal(clamp('a'.repeat(50)).truncated, true);
});
test('截断加省略号', () => {
  assert.ok(clamp('a'.repeat(50)).text.endsWith('…'));
});
test('多余空白被压缩', () => {
  assert.equal(clamp('a   b').text, 'a b');
});
test('重名加序号', () => {
  assert.equal(unique('a', ['a']), 'a (2)');
});
test('多个重名递增序号', () => {
  assert.equal(unique('a', ['a', 'a (2)']), 'a (3)');
});
test('不重名原样返回', () => {
  assert.equal(unique('a', ['b']), 'a');
});
test('空正文给兜底标题', () => {
  assert.equal(fallback(''), '无标题');
});
test('取第一句做标题', () => {
  assert.equal(fallback('第一句。第二句。'), '第一句');
});
test('来源被截短', () => {
  assert.ok(withSource('t', 'x'.repeat(200)).source.length <= 80);
});
