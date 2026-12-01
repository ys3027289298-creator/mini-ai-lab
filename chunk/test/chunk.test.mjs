
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixedChunks, paragraphChunks, coverage } from '../src/chunk.mjs';

test('定长切分覆盖全文', () => {
  const chunks = fixedChunks('a'.repeat(250), { size: 100, overlap: 20 });
  assert.equal(chunks[chunks.length - 1].end, 250);
});
test('重叠让相邻块共享内容', () => {
  const chunks = fixedChunks('abcdefghij', { size: 4, overlap: 2 });
  assert.equal(chunks[0].text, 'abcd');
  assert.equal(chunks[1].text, 'cdef');
});
test('非法参数返回空', () => {
  assert.deepEqual(fixedChunks('abc', { size: 0 }), []);
});
test('重叠不小于块长返回空', () => {
  assert.deepEqual(fixedChunks('abc', { size: 10, overlap: 10 }), []);
});
test('按段落切', () => {
  const r = paragraphChunks('aa\n\nbb', { maxLen: 100 });
  assert.equal(r.length, 1);
});
test('超长段落按句子切', () => {
  const r = paragraphChunks('a'.repeat(50) + '。' + 'b'.repeat(50), { maxLen: 60 });
  assert.ok(r.length >= 2);
});
test('空文本返回空数组', () => {
  assert.deepEqual(paragraphChunks('', { maxLen: 10 }), []);
});
test('覆盖率为 1', () => {
  const chunks = fixedChunks('x'.repeat(100), { size: 20, overlap: 5 });
  assert.equal(coverage('x'.repeat(100), chunks, { size: 20 }).covered, 1);
});
test('无重叠时重复率为 0', () => {
  const chunks = fixedChunks('x'.repeat(100), { size: 20, overlap: 0 });
  assert.equal(coverage('x'.repeat(100), chunks, {}).duplicateRatio, 0);
});
test('有重叠时重复率为正', () => {
  const chunks = fixedChunks('x'.repeat(100), { size: 20, overlap: 5 });
  assert.ok(coverage('x'.repeat(100), chunks, {}).duplicateRatio > 0);
});
