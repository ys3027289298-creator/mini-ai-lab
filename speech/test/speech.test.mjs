
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { segment, align, mergeResults, checkDuration } from '../src/speech.mjs';

test('短音频一段', () => {
  assert.equal(segment(10000).length, 1);
});
test('长音频多段', () => {
  assert.ok(segment(90000).length > 1);
});
test('末段不超总长', () => {
  const s = segment(90000);
  assert.equal(s[s.length - 1].end, 90000);
});
test('相邻段有重叠', () => {
  const s = segment(90000);
  assert.ok(s[1].start < s[0].end);
});
test('时间戳加上段起点', () => {
  const r = align([{ start: 0, end: 100, text: 'a' }], 5000);
  assert.equal(r[0].start, 5000);
});
test('对齐后文本不变', () => {
  assert.equal(align([{ start: 0, end: 1, text: 'x' }], 100)[0].text, 'x');
});
test('交叠的重复词被去掉', () => {
  const r = mergeResults([
    [{ start: 0, end: 100, text: 'a' }, { start: 500, end: 600, text: 'b' }],
    [{ start: 510, end: 610, text: 'b' }],
  ]);
  assert.equal(r.length, 2);
});
test('不同词都保留', () => {
  const r = mergeResults([[{ start: 0, end: 1, text: 'a' }], [{ start: 0, end: 1, text: 'b' }]]);
  assert.equal(r.length, 2);
});
test('合并后按时间排序', () => {
  const r = mergeResults([[{ start: 900, end: 1000, text: 'b' }], [{ start: 0, end: 10, text: 'a' }]]);
  assert.equal(r[0].text, 'a');
});
test('时长在限内', () => {
  assert.equal(checkDuration(1000).ok, true);
});
test('超时长被拒', () => {
  assert.equal(checkDuration(9000000).tooLong, true);
});
