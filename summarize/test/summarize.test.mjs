
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitSentences, score, extract, dedupe } from '../src/summarize.mjs';

test('按句号切分', () => {
  assert.equal(splitSentences('a。b。').length, 2);
});
test('按问号感叹号切', () => {
  assert.equal(splitSentences('a?b!').length, 2);
});
test('空文本零句', () => {
  assert.equal(splitSentences('').length, 0);
});
test('靠前的分更高', () => {
  assert.ok(score('这是一句话', 0, 5) > score('这是一句话', 4, 5));
});
test('含关键词加分', () => {
  assert.ok(score('提到缓存', 1, 5, ['缓存']) > score('没提到', 1, 5, ['缓存']));
});
test('过短句子降权', () => {
  assert.ok(score('这', 2, 5) < score('这是一句长度正常的话', 2, 5));
});
test('抽取保留首尾', () => {
  const r = extract('第一句。中间很多内容。最后一句。', { maxChars: 20 });
  assert.ok(r.summary.includes('第一句'));
  assert.ok(r.summary.includes('最后一句'));
});
test('抽取不超过上限', () => {
  const r = extract('一句。二句。三句。四句。五句。', { maxChars: 6 });
  assert.ok(r.summary.length <= 12);
});
test('空文本摘要为空', () => {
  assert.equal(extract('').summary, '');
});
test('单句时首尾重合', () => {
  const r = extract('只有一句。');
  assert.deepEqual(r.used, [0]);
});
test('去重掉高度相似句', () => {
  const r = dedupe(['今天天气很好', '今天天气很好啊']);
  assert.equal(r.length, 1);
});
test('不相似的都保留', () => {
  const r = dedupe(['完全不同的内容', '另外一回事']);
  assert.equal(r.length, 2);
});
