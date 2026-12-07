
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { convert, span, normalize, check } from '../src/normalize.mjs';

test('逐字数字折叠为阿拉伯数字', () => {
  assert.equal(convert('一五零零'), '1500');
  assert.equal(convert('价格一五零零元'), '价格1500元');
});

test('单个数字字不折叠，避免把"一个人"改成"1个人"', () => {
  assert.equal(convert('一个人'), '一个人');
});

test('跨度记录源字与规范字的位置对应', () => {
  const r = span('一五零零');
  assert.deepEqual(r, [{ sourceFrom: 0, sourceTo: 4, normFrom: 0, normTo: 4 }]);
});

test('混合文本中只折叠数字段', () => {
  const r = span('房号一五零');
  assert.deepEqual(r[0], { sourceFrom: 0, sourceTo: 1, normFrom: 0, normTo: 1 });
  assert.deepEqual(r[2], { sourceFrom: 2, sourceTo: 5, normFrom: 2, normTo: 5 });
});

test('规范化后的时间戳取自首字起点到末字终点', () => {
  const words = [
    { text: '一', start: 0, end: 100 },
    { text: '五', start: 100, end: 200 },
    { text: '零', start: 200, end: 300 },
    { text: '零', start: 300, end: 400 },
  ];
  const r = normalize(words, { unit: '元' });
  assert.equal(r.text, '1500元');
  assert.equal(r.tokens.length, 1);
  assert.deepEqual(r.tokens[0], { text: '1500', start: 0, end: 400 });
});

test('时间区间被源字覆盖且总时长不变才通过', () => {
  const words = [
    { text: '一', start: 0, end: 100 },
    { text: '五', start: 100, end: 200 },
    { text: '零', start: 200, end: 300 },
  ];
  const r = normalize(words);
  assert.equal(check(words, r).ok, true);
});

test('业务单位由参数定出', () => {
  assert.equal(normalize([{ text: '三', start: 0, end: 100 }, { text: '八', start: 100, end: 200 }], { unit: '号' }).text, '38号');
});
