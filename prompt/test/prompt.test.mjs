
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render, unfilled, fitBudget, compose } from '../src/prompt.mjs';

test('占位替换', () => {
  assert.equal(render('hi {{name}}', { name: 'a' }), 'hi a');
});
test('缺失变量保留占位', () => {
  assert.equal(render('hi {{name}}', {}), 'hi {{name}}');
});
test('多个占位', () => {
  assert.equal(render('{{a}}-{{b}}', { a: 1, b: 2 }), '1-2');
});
test('查未填充占位', () => {
  assert.deepEqual(unfilled('{{a}} {{b}}'), ['a', 'b']);
});
test('无占位返回空', () => {
  assert.deepEqual(unfilled('plain'), []);
});

test('预算内全保留', () => {
  const r = fitBudget([{ text: 'abcd' }], { maxTokens: 10 });
  assert.equal(r.dropped, 0);
});
test('超预算丢弃', () => {
  const r = fitBudget([{ text: 'a'.repeat(100) }], { maxTokens: 5 });
  assert.equal(r.dropped, 1);
});
test('优先丢低优先级', () => {
  const r = fitBudget([
    { text: 'a'.repeat(40), priority: 2 },
    { text: 'b'.repeat(40), priority: 0 },
  ], { maxTokens: 15 });
  assert.equal(r.blocks.length, 1);
  assert.equal(r.blocks[0].priority, 2);
});
test('同优先级先丢更长的', () => {
  // 80 字符约 20 token，10 字符约 3 token；上限 5 时只需丢掉长的那个
  const r = fitBudget([
    { text: 'a'.repeat(80) },
    { text: 'b'.repeat(10) },
  ], { maxTokens: 5 });
  assert.equal(r.dropped, 1);
  assert.equal(r.blocks[0].text.length, 10);
  assert.ok(r.used <= 5);
});
test('全部丢弃后 used 为 0', () => {
  const r = fitBudget([{ text: 'x'.repeat(100) }], { maxTokens: 0 });
  assert.equal(r.used, 0);
});

test('拼装带 system', () => {
  const m = compose('sys', [{ text: 'u1' }]);
  assert.equal(m[0].role, 'system');
  assert.equal(m[1].content, 'u1');
});
test('无 system 只留用户', () => {
  assert.equal(compose(null, [{ text: 'u' }]).length, 1);
});
