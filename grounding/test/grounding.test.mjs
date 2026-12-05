
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractClaims, supported, citationGap, confidence } from '../src/grounding.mjs';

test('按句切分断言', () => {
  assert.equal(extractClaims('第一句话在这里。第二句也在这里。').length, 2);
});
test('短句被过滤', () => {
  assert.equal(extractClaims('好。').length, 0);
});
test('空输入返回空', () => {
  assert.deepEqual(extractClaims(''), []);
});

test('实体命中算支撑', () => {
  const r = supported('北京是中国的首都', ['北京是中国的首都']);
  assert.equal(r.ok, true);
});
test('完全不沾边不支撑', () => {
  assert.equal(supported('北京是首都', ['上海天气很好']).ok, false);
});
test('返回命中比例', () => {
  const r = supported('北京和上海', ['北京']);
  assert.equal(r.total > 0, true);
});

test('全部有支撑缺口为 0', () => {
  const r = citationGap(['北京是首都'], ['北京是首都']);
  assert.equal(r.ratio, 0);
});
test('无支撑缺口为 1', () => {
  const r = citationGap(['不相关的一句话'], ['完全另一件事']);
  assert.equal(r.ratio, 1);
});
test('列出未支撑项', () => {
  const r = citationGap(['不相关的一句话'], ['别的内容']);
  assert.equal(r.items.length, 1);
});
test('空断言缺口为 0', () => {
  assert.equal(citationGap([], []).ratio, 0);
});

test('置信度计算', () => {
  assert.equal(confidence(['北京是首都'], ['北京是首都']), 1);
});
test('空断言置信度为 0', () => {
  assert.equal(confidence([], []), 0);
});
test('部分支撑', () => {
  const c = confidence(['北京是首都', '不相关的话'], ['北京是首都']);
  assert.ok(c > 0 && c < 1);
});
