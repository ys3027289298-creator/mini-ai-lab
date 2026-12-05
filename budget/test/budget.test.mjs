
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimate, createBudget } from '../src/budget.mjs';

test('按字符估 token', () => {
  assert.equal(estimate('abcd'), 2);
});
test('空文本为 0', () => {
  assert.equal(estimate(''), 0);
});
test('带固定开销', () => {
  assert.equal(estimate('ab', { overhead: 10 }), 11);
});
test('预留后上限变小', () => {
  const b = createBudget({ maxTokens: 1000, reserve: 0.1 });
  assert.equal(b.limit, 900);
});

test('预算内全保留', () => {
  const b = createBudget({ maxTokens: 1000 });
  const r = b.fit([{ text: 'a'.repeat(100) }]);
  assert.equal(r.dropped, 0);
});
test('超预算丢弃', () => {
  const b = createBudget({ maxTokens: 10 });
  const r = b.fit([{ text: 'a'.repeat(100) }]);
  assert.equal(r.dropped, 1);
});
test('先丢低优先级', () => {
  const b = createBudget({ maxTokens: 30 });
  const r = b.fit([
    { text: 'a'.repeat(40), priority: 5 },
    { text: 'b'.repeat(40), priority: 1 },
  ]);
  assert.equal(r.blocks[0].priority, 5);
});
test('同优先级丢更长', () => {
  const b = createBudget({ maxTokens: 30 });
  const r = b.fit([
    { text: 'a'.repeat(80) },
    { text: 'b'.repeat(10) },
  ]);
  assert.equal(r.blocks[0].text.length, 10);
});
test('空输入安全', () => {
  assert.equal(createBudget({ maxTokens: 10 }).fit([]).dropped, 0);
});

test('消息少不滚动', () => {
  const b = createBudget({ maxTokens: 1000 });
  const r = b.roll([{ text: 'a' }, { text: 'b' }], { keepRecent: 4 });
  assert.equal(r.summary, null);
});
test('消息多则滚动', () => {
  const b = createBudget({ maxTokens: 1000 });
  const msgs = Array.from({ length: 8 }, (_, i) => ({ text: 'm' + i }));
  const r = b.roll(msgs, { keepRecent: 4 });
  assert.equal(r.recent.length, 4);
  assert.ok(r.summary);
});
test('滚动节省额度为正', () => {
  const b = createBudget({ maxTokens: 1000 });
  const msgs = Array.from({ length: 20 }, (_, i) => ({ text: 'x'.repeat(100) }));
  const r = b.roll(msgs, { keepRecent: 4, summaryCost: 50 });
  assert.ok(r.saved > 0);
});
