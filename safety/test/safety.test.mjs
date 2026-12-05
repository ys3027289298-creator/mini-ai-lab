
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, thresholdFor, createReviewQueue, falsePositiveRate } from '../src/safety.mjs';

test('低分安全', () => {
  assert.equal(classify(0.1), 'safe');
});
test('中分进人审', () => {
  assert.equal(classify(0.6), 'review');
});
test('高分拦截', () => {
  assert.equal(classify(0.9), 'block');
});
test('边界值', () => {
  assert.equal(classify(0.85), 'block');
  assert.equal(classify(0.5), 'review');
});
test('非法分数返回 null', () => {
  assert.equal(classify(1.5), null);
});
test('儿童场景更严', () => {
  const t = thresholdFor('children');
  assert.equal(classify(0.65, t), 'block');
});
test('内部场景更松', () => {
  const t = thresholdFor('internal');
  assert.equal(classify(0.65, t), 'safe');
});
test('未知场景用公共策略', () => {
  assert.deepEqual(thresholdFor('x'), thresholdFor('public'));
});

test('入队', () => {
  assert.equal(createReviewQueue().push({ id: 1, score: 0.6, text: 'a' }).ok, true);
});
test('高优先出队', () => {
  const q = createReviewQueue();
  q.push({ id: 1, score: 0.6, text: 'a' });
  q.push({ id: 2, score: 0.8, text: 'b' });
  assert.equal(q.next().id, 2);
});
test('队满拒低分', () => {
  const q = createReviewQueue({ maxSize: 1 });
  q.push({ id: 1, score: 0.9, text: 'a' });
  assert.equal(q.push({ id: 2, score: 0.1, text: 'b' }).reason, 'full_low_score');
});
test('队满挤掉最低分', () => {
  const q = createReviewQueue({ maxSize: 1 });
  q.push({ id: 1, score: 0.5, text: 'a' });
  assert.equal(q.push({ id: 2, score: 0.9, text: 'b' }).ok, true);
  assert.equal(q.peek().id, 2);
});

test('误伤率', () => {
  assert.equal(falsePositiveRate(10, 2), 0.2);
});
test('零拦截返回 -1', () => {
  assert.equal(falsePositiveRate(0, 0), -1);
});
test('判定数超过拦截数返回 -1', () => {
  assert.equal(falsePositiveRate(5, 10), -1);
});
