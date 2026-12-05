
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grade, shouldRewrite, nextRound, converged } from '../src/critique.mjs';

test('事实错误最严重', () => {
  assert.equal(grade({ type: 'factual' }).severity, 3);
});
test('格式问题最轻', () => {
  assert.equal(grade({ type: 'format' }).severity, 1);
});
test('影响结论时严重度翻倍', () => {
  assert.equal(grade({ type: 'incomplete', affectsConclusion: true }).severity, 4);
});
test('未知类型按最轻', () => {
  assert.equal(grade({ type: 'x' }).severity, 1);
});
test('严重问题要重写', () => {
  assert.equal(shouldRewrite([{ type: 'factual' }]).rewrite, true);
});
test('轻微问题不重写', () => {
  assert.equal(shouldRewrite([{ type: 'style' }]).rewrite, false);
});
test('空问题不重写', () => {
  assert.equal(shouldRewrite([]).rewrite, false);
});
test('多轮未达上限继续', () => {
  assert.equal(nextRound(0).stop, false);
});
test('达到上限停止', () => {
  assert.equal(nextRound(2, { maxRounds: 2 }).stop, true);
});
test('没有上一轮不算收敛', () => {
  assert.equal(converged(null, [{ type: 'a' }]), false);
});
test('问题类型相同算收敛', () => {
  assert.equal(converged([{ type: 'a' }], [{ type: 'a' }]), true);
});
test('问题类型变化不算收敛', () => {
  assert.equal(converged([{ type: 'a' }], [{ type: 'b' }]), false);
});
