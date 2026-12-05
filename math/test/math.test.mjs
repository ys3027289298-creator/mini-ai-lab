
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractExpr, evaluate, toBase, check } from '../src/math.mjs';

test('抽取加法', () => {
  assert.deepEqual(extractExpr('3 + 5 等于'), { a: 3, op: '+', b: 5 });
});
test('抽取乘号别名', () => {
  assert.equal(extractExpr('3 × 5').op, '*');
});
test('抽取除号别名', () => {
  assert.equal(extractExpr('8 ÷ 2').op, '/');
});
test('没有算式返回 null', () => {
  assert.equal(extractExpr('没有数字'), null);
});
test('加法求值', () => {
  assert.equal(evaluate({ a: 3, op: '+', b: 5 }).value, 8);
});
test('除零被拒', () => {
  assert.equal(evaluate({ a: 1, op: '/', b: 0 }).reason, 'div_zero');
});
test('除法有精度控制', () => {
  assert.equal(evaluate({ a: 1, op: '/', b: 3 }, { precision: 3 }).value, 0.333);
});
test('空表达式报错', () => {
  assert.equal(evaluate(null).reason, 'no_expr');
});
test('米是基准单位', () => {
  assert.equal(toBase(1, 'm').meters, 1);
});
test('厘米换算', () => {
  assert.equal(toBase(100, 'cm').meters, 1);
});
test('未知单位报错', () => {
  assert.equal(toBase(1, 'x').reason, 'unknown_unit');
});
test('答案一致通过', () => {
  assert.equal(check(8, 8).ok, true);
});
test('浮点误差内通过', () => {
  assert.equal(check(0.3000000001, 0.3).ok, true);
});
test('答案不符', () => {
  assert.equal(check(9, 8).ok, false);
});
