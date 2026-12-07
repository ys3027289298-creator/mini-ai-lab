
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fill, escape, fit, fingerprint } from '../src/template.mjs';

test('简单替换', () => {
  assert.equal(fill('你好 {{n}}', { n: '世界' }).text, '你好 世界');
});
test('缺变量报告', () => {
  assert.deepEqual(fill('{{a}}{{b}}', { a: 1 }).missing, ['b']);
});
test('都齐了算成功', () => {
  assert.equal(fill('{{a}}', { a: 1 }).ok, true);
});
test('重复占位只报一次', () => {
  assert.deepEqual(fill('{{a}}{{a}}', {}).missing, ['a']);
});
test('转义左括号', () => {
  assert.ok(!escape('{{x}}').includes('{{'));
});
test('转义右括号', () => {
  assert.ok(!escape('{{x}}').includes('}}'));
});
test('长度够', () => {
  assert.equal(fit('a', {}, 10).ok, true);
});
test('超长给出超出量', () => {
  assert.equal(fit('a', { x: 'bbbbbb' }, 3).over, 4);
});
test('变量值不同指纹相同', () => {
  assert.equal(fingerprint('a {{x}}'), fingerprint('a {{y}}'));
});
test('结构不同指纹不同', () => {
  assert.notEqual(fingerprint('a {{x}}'), fingerprint('a b {{x}}'));
});
