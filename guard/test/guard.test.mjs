
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check, redact, order, rate } from '../src/guard.mjs';

test('命中规则', () => {
  assert.equal(check('abc', [{ id: 1, pattern: /b/ }]).hits.length, 1);
});
test('未命中为空', () => {
  assert.equal(check('abc', [{ id: 1, pattern: /z/ }]).hits.length, 0);
});
test('块规则不通过', () => {
  assert.equal(check('abc', [{ id: 1, pattern: /b/, action: 'block' }]).ok, false);
});
test('改写规则仍通过', () => {
  assert.equal(check('abc', [{ id: 1, pattern: /b/, action: 'redact' }]).ok, true);
});
test('命中位置正确', () => {
  assert.equal(check('abc', [{ id: 1, pattern: /b/ }]).hits[0].at, 1);
});
test('改写替换命中段', () => {
  assert.equal(redact('abc', [{ at: 1, text: 'b' }]), 'a*c');
});
test('改写多段不串位', () => {
  assert.equal(redact('abcde', [{ at: 1, text: 'b' }, { at: 3, text: 'd' }]), 'a*c*e');
});
test('块规则排前面', () => {
  assert.equal(order([{ action: 'redact' }, { action: 'block' }])[0].action, 'block');
});
test('命中率保留三位', () => {
  assert.equal(rate(3, 1).rate, 0.333);
});
test('零批次命中率为零', () => {
  assert.equal(rate(0, 5).rate, 0);
});
