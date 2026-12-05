
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toposort, budgetExceeded, loopDetected, shouldStop } from '../src/planner.mjs';

test('无依赖保持原顺序', () => {
  const r = toposort([{ id: 'a' }, { id: 'b' }]);
  assert.deepEqual(r.order, ['a', 'b']);
});
test('依赖排在前', () => {
  const r = toposort([{ id: 'b', needs: ['a'] }, { id: 'a' }]);
  assert.deepEqual(r.order, ['a', 'b']);
});
test('缺失的依赖被忽略', () => {
  const r = toposort([{ id: 'a', needs: ['x'] }]);
  assert.deepEqual(r.order, ['a']);
});
test('环被检测出来', () => {
  const r = toposort([{ id: 'a', needs: ['b'] }, { id: 'b', needs: ['a'] }]);
  assert.deepEqual(r.cyclic.sort(), ['a', 'b']);
});
test('链式依赖正确排序', () => {
  const r = toposort([{ id: 'c', needs: ['b'] }, { id: 'b', needs: ['a'] }, { id: 'a' }]);
  assert.deepEqual(r.order, ['a', 'b', 'c']);
});
test('步数超预算', () => {
  assert.equal(budgetExceeded({ steps: 25, ms: 0 }).reason, 'steps');
});
test('时间超预算', () => {
  assert.equal(budgetExceeded({ steps: 1, ms: 90000 }).reason, 'time');
});
test('预算内返回剩余', () => {
  const r = budgetExceeded({ steps: 5, ms: 1000 }, { maxSteps: 20, maxMs: 60000 });
  assert.equal(r.remaining.steps, 15);
});
test('接近上限时比例高', () => {
  const r = budgetExceeded({ steps: 19, ms: 0 }, { maxSteps: 20, maxMs: 60000 });
  assert.ok(r.ratio > 0.9);
});
test('连续重复判为打转', () => {
  assert.equal(loopDetected(['a', 'a', 'a']).loop, true);
});
test('交替动作不算打转', () => {
  assert.equal(loopDetected(['a', 'b', 'a', 'b']).loop, false);
});
test('阈值可调', () => {
  assert.equal(loopDetected(['a', 'a'], { threshold: 2 }).loop, true);
});
test('目标达成要停', () => {
  assert.equal(shouldStop(true, 3).stop, true);
});
test('目标未达成继续', () => {
  assert.equal(shouldStop(false, 3).stop, false);
});
