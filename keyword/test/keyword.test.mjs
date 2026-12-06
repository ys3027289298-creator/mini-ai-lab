
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokens, rank, phrases, dropSubsumed } from '../src/keyword.mjs';

test('切词转小写', () => {
  assert.deepEqual(tokens('Hello World'), ['hello', 'world']);
});
test('标点被清掉', () => {
  assert.deepEqual(tokens('a, b.'), ['a', 'b']);
});
test('按频次排序', () => {
  const r = rank('alpha alpha beta');
  assert.equal(r[0].word, 'alpha');
});
test('停用词被过滤', () => {
  const r = rank('the alpha the', { stopwords: ['the'] });
  assert.equal(r.length, 1);
});
test('单词被过滤', () => {
  assert.equal(rank('a ab').length, 1);
});
test('限制返回条数', () => {
  assert.ok(rank('aa bb cc dd', { top: 2 }).length <= 2);
});
test('相邻高频词合成短语', () => {
  const r = phrases('new york new york');
  assert.equal(r[0].phrase, 'new york');
});
test('只出现一次的短语不算', () => {
  assert.equal(phrases('a b c d').length, 0);
});
test('短碎片被剔除', () => {
  const r = dropSubsumed([{ word: 'new' }, { word: 'new york' }]);
  assert.equal(r.length, 1);
});
test('不相关的都保留', () => {
  assert.equal(dropSubsumed([{ word: 'a' }, { word: 'b' }]).length, 2);
});
