
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitLong, replaceTerms, outline, keepNumbers } from '../src/simplify.mjs';

test('短句不动', () => {
  assert.deepEqual(splitLong('abc。'), ['abc。']);
});
test('长句被拆开', () => {
  const r = splitLong('一，二，三，四，五，六', { maxLen: 5 });
  assert.ok(r.length > 1);
});
test('拆分后每句不过长', () => {
  const r = splitLong('一，二，三，四，五，六', { maxLen: 5 });
  assert.ok(r.every((s) => s.length <= 8));
});
test('替换术语', () => {
  assert.equal(replaceTerms('用 API 调', { API: '接口' }).text, '用 接口 调');
});
test('记录替换过的术语', () => {
  assert.deepEqual(replaceTerms('用 API', { API: '接口' }).used, ['API']);
});
test('没出现不替换', () => {
  assert.deepEqual(replaceTerms('abc', { API: 'x' }).used, []);
});
test('分级取第一句做结论', () => {
  assert.equal(outline('结论。细节一。细节二。').summary, '结论。');
});
test('分级细节不含结论', () => {
  assert.equal(outline('结论。细节。').details.length, 1);
});
test('数字未丢失', () => {
  assert.equal(keepNumbers('共 3 项', '一共 3 个').ok, true);
});
test('数字丢失被指出', () => {
  assert.deepEqual(keepNumbers('共 3 项', '共几个').lost, ['3']);
});
