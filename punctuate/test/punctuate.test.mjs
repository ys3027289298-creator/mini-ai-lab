
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { insert, sourceMap, render, verify } from '../src/punctuate.mjs';

const words = [
  { index: 0, text: '你', start: 0, end: 200, sourceIndex: 0 },
  { index: 1, text: '好', start: 200, end: 400, sourceIndex: 1 },
  { index: 2, text: '世界', start: 400, end: 800, sourceIndex: 2 },
];

test('标点以插入方式加在指定词之后', () => {
  const r = insert(words, [{ afterWord: 1, mark: '，' }, { afterWord: 2, mark: '。' }]);
  assert.equal(r.map((t) => t.text).join(''), '你好，世界。');
  assert.equal(r.filter((t) => t.punct).length, 2);
});

test('原始词不被标点替换', () => {
  const r = insert(words, [{ afterWord: 2, mark: '。' }]);
  assert.deepEqual(r.filter((t) => !t.punct).map((t) => t.text), ['你', '好', '世界']);
});

test('sourceMap 中插入标点映射为 -1，原字映射回原始序号', () => {
  const r = insert(words, [{ afterWord: 1, mark: '，' }]);
  const { map, length } = sourceMap(r);
  assert.equal(length, 5);
  assert.deepEqual(map, [0, 1, -1, 2, 2]);
});

test('渲染结果的时间轴只来自原始词', () => {
  const r = insert(words, [{ afterWord: 2, mark: '。' }]);
  const { text, words: timed } = render(r);
  assert.equal(text, '你好世界。');
  assert.equal(timed.length, 3);
  assert.deepEqual(timed[2], { text: '世界', start: 400, end: 800 });
});

test('去标点后与原文逐字相等则通过', () => {
  const r = insert(words, [{ afterWord: 2, mark: '。' }]);
  assert.equal(verify(r, '你好世界').ok, true);
});

test('原文被替换时校验失败', () => {
  const tampered = [{ index: 0, text: '您', start: 0, end: 200 }];
  assert.equal(verify(tampered, '你').ok, false);
});
