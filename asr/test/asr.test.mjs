
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { segment, stamp, lowConfidence, join } from '../src/asr.mjs';

test('按句号分段', () => {
  assert.equal(segment('a。b。', 1).length, 2);
});
test('超长强制断', () => {
  assert.ok(segment('a'.repeat(100), 10).length > 1);
});
test('空串不分段', () => {
  assert.equal(segment('', 10).length, 0);
});
test('时间戳递增', () => {
  const r = stamp(['aa', 'bb'], 100);
  assert.ok(r[1].start >= r[0].start);
});
test('末段结束等于总时长', () => {
  const r = stamp(['aa', 'bb'], 100);
  assert.equal(r[1].end, 100);
});
test('低置信度被挑出', () => {
  assert.equal(lowConfidence([{ text: 'a', confidence: 0.3 }]).length, 1);
});
test('高置信度不挑', () => {
  assert.equal(lowConfidence([{ text: 'a', confidence: 0.9 }]).length, 0);
});
test('缺标点时补逗号', () => {
  assert.equal(join(['a', 'b']), 'a，b');
});
test('已有标点不补', () => {
  assert.equal(join(['a。', 'b']), 'a。b');
});
