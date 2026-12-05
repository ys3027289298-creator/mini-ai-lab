
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fill, validate, ask, normalize } from '../src/slot.mjs';

test('填充空槽', () => {
  assert.equal(fill({}, { a: 1 }).slots.a, 1);
});
test('默认覆盖旧值', () => {
  assert.equal(fill({ a: 1 }, { a: 2 }).slots.a, 2);
});
test('不覆盖模式下保留旧值', () => {
  assert.equal(fill({ a: 1 }, { a: 2 }, { overwrite: false }).slots.a, 1);
});
test('空字符串不覆盖已有值', () => {
  assert.equal(fill({ a: 1 }, { a: '' }).slots.a, 1);
});
test('null 被忽略', () => {
  assert.equal(fill({}, { a: null }).slots.a, undefined);
});
test('记录填充了哪些槽', () => {
  assert.deepEqual(fill({}, { a: 1, b: 2 }).filled, ['a', 'b']);
});
test('必填缺失被指出', () => {
  const r = validate({}, { a: { required: true } });
  assert.equal(r.errors[0].reason, 'missing');
});
test('类型不符被指出', () => {
  const r = validate({ a: 'x' }, { a: { type: 'number' } });
  assert.equal(r.errors[0].reason, 'type');
});
test('正则不符被指出', () => {
  const r = validate({ a: 'x' }, { a: { pattern: /^\d+$/ } });
  assert.equal(r.errors[0].reason, 'pattern');
});
test('枚举外被指出', () => {
  const r = validate({ a: 'x' }, { a: { enum: ['y'] } });
  assert.equal(r.errors[0].reason, 'enum');
});
test('合法通过', () => {
  assert.equal(validate({ a: 1 }, { a: { type: 'number', required: true } }).ok, true);
});
test('追问第一个缺失的必填', () => {
  const r = ask({ a: { required: true }, b: { required: true } }, {});
  assert.equal(r.slot, 'a');
});
test('都填了不追问', () => {
  assert.equal(ask({ a: { required: true } }, { a: 1 }), null);
});
test('归一化应用规则', () => {
  assert.equal(normalize({ d: '2026/1/5' }, { d: (s) => s.replace(/\//g, '-') }).d, '2026-1-5');
});
test('没有规则的槽不变', () => {
  assert.equal(normalize({ a: 1 }).a, 1);
});
