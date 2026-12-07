
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { split, align, id, cover } from '../src/segmenter.mjs';

test('按长度切', () => {
  assert.equal(split('abcdef', 3).length, 2);
});
test('最后一块补齐', () => {
  assert.equal(split('abcdefg', 3).pop().text, 'g');
});
test('有重叠时块数变多', () => {
  assert.ok(split('abcdef', 3, 1).length > split('abcdef', 3).length);
});
test('序号从零连续', () => {
  assert.deepEqual(split('abcdef', 2).map((c) => c.index), [0, 1, 2]);
});
test('切点对齐句号', () => {
  assert.equal(align('ab。cd', 3).cut, 3);
});
test('找不到句号按长度', () => {
  assert.equal(align('abcdef', 3).cut, 3);
});
test('块标识含序号', () => {
  assert.ok(id({ index: 2, text: 'a' }).startsWith('2:'));
});
test('相同内容标识相同', () => {
  assert.equal(id({ index: 0, text: 'a' }), id({ index: 0, text: 'a' }));
});
test('无缺口覆盖完整', () => {
  assert.equal(cover(split('abcdef', 3), 'abcdef').ok, true);
});
test('有缺口被查出', () => {
  assert.equal(cover([{ from: 0, to: 2 }, { from: 5, to: 6 }], 'abcdef').gap, 3);
});
