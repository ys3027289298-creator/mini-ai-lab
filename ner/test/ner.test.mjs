
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extract, dedupe, normalize, valid } from '../src/ner.mjs';

test('识别单字实体', () => {
  assert.equal(extract(['a'], ['B-PER']).length, 1);
});
test('连续标签合并', () => {
  assert.equal(extract(['a', 'b'], ['B-PER', 'I-PER'])[0].text, 'ab');
});
test('遇到无标签断开', () => {
  assert.equal(extract(['a', 'x', 'b'], ['B-PER', 'O', 'B-PER']).length, 2);
});
test('类型切换断开', () => {
  assert.equal(extract(['a', 'b'], ['B-PER', 'B-LOC']).length, 2);
});
test('非目标类型被忽略', () => {
  assert.equal(extract(['a'], ['B-MISC']).length, 0);
});
test('重叠实体保留长的', () => {
  const r = dedupe([{ text: 'abc', start: 0, end: 3 }, { text: 'b', start: 1, end: 2 }]);
  assert.equal(r.length, 1);
});
test('不重叠都保留', () => {
  const r = dedupe([{ text: 'a', start: 0, end: 1 }, { text: 'b', start: 2, end: 3 }]);
  assert.equal(r.length, 2);
});
test('归一大小写空白', () => {
  assert.equal(normalize('  A  B '), 'a b');
});
test('位置合法', () => {
  assert.equal(valid({ start: 0, end: 2 }, 'abc').ok, true);
});
test('位置越界', () => {
  assert.equal(valid({ start: 0, end: 9 }, 'abc').ok, false);
});
