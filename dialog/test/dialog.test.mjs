
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { push, topicChanged, interrupt, idleReset, select } from '../src/dialog.mjs';

test('新轮次在最前', () => {
  assert.equal(push([{ text: 'a' }], { text: 'b' }).turns[0].text, 'b');
});
test('超过上限丢弃最旧', () => {
  const r = push([{ text: 'a' }, { text: 'b' }], { text: 'c' }, { maxTurns: 2 });
  assert.equal(r.turns.length, 2);
  assert.equal(r.dropped.text, 'b');
});
test('不同话题被识别', () => {
  assert.equal(topicChanged('天气怎么样', '订单退款'), true);
});
test('相同话题保持', () => {
  assert.equal(topicChanged('订单退款', '订单退款进度'), false);
});
test('无历史不算换话题', () => {
  assert.equal(topicChanged(null, 'x'), false);
});
test('进行中被打断', () => {
  assert.equal(interrupt({ inProgress: true }).interrupted, true);
});
test('未进行中不算打断', () => {
  assert.equal(interrupt({ inProgress: false }).interrupted, false);
});
test('空闲未超时不重置', () => {
  assert.equal(idleReset(0, 1000).reset, false);
});
test('空闲超时重置', () => {
  assert.equal(idleReset(0, 700000).reset, true);
});
test('最近的轮次原文保留', () => {
  const r = select([{ text: 'a' }, { text: 'b' }, { text: 'c' }, { text: 'd' }], { keepRecent: 2 });
  assert.equal(r.recent.length, 2);
});
test('超出预算的旧轮次被丢', () => {
  const r = select([{ text: 'x'.repeat(100) }, { text: 'y'.repeat(100) }], { keepRecent: 0, maxChars: 50 });
  assert.equal(r.older.length, 0);
});
