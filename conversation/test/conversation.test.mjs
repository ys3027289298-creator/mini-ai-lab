
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trim, switchTopic, cite, interrupt } from '../src/conversation.mjs';

test('轮次未超上限不裁剪', () => {
  assert.equal(trim([1, 2]).trimmed, 0);
});
test('超上限裁剪中间', () => {
  const r = trim(Array.from({ length: 20 }, (_, i) => i), { maxTurns: 5 });
  assert.equal(r.turns.length, 5);
});
test('保留首轮', () => {
  const r = trim(Array.from({ length: 20 }, (_, i) => i), { maxTurns: 5 });
  assert.equal(r.turns[0], 0);
});
test('不保留首轮', () => {
  const r = trim(Array.from({ length: 20 }, (_, i) => i), { maxTurns: 5, keepFirst: false });
  assert.equal(r.turns[0], 15);
});
test('完全不同切话题', () => {
  assert.equal(switchTopic('a b', 'c d').switched, true);
});
test('高度重合不切', () => {
  assert.equal(switchTopic('a b c', 'a b c').switched, false);
});
test('空内容切话题', () => {
  assert.equal(switchTopic('', 'a').switched, true);
});
test('引用命中的轮次', () => {
  assert.equal(cite('abcdefgh', [{ id: 1, text: 'abcdefghxx' }]).length, 1);
});
test('打断标记未完成', () => {
  assert.equal(interrupt({}, 0).complete, false);
});
