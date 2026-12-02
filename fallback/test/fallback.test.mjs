
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldFallback, qualityGate, canFallback, reasonStats } from '../src/fallback.mjs';

test('限流该降级', () => {
  assert.equal(shouldFallback({ code: 429 }).ok, true);
});
test('超时该降级', () => {
  assert.equal(shouldFallback({ code: 504 }).reason, 'timeout');
});
test('5xx 该降级', () => {
  assert.equal(shouldFallback({ status: 503 }).ok, true);
});
test('4xx 不降级', () => {
  assert.equal(shouldFallback({ code: 400 }).ok, false);
});

test('长度够通过', () => {
  assert.equal(qualityGate('x'.repeat(30)).pass, true);
});
test('太短不通过', () => {
  assert.equal(qualityGate('short').reason, 'too_short');
});
test('格式不符不通过', () => {
  assert.equal(qualityGate('x'.repeat(30), { mustMatch: /^\{/ }).reason, 'format');
});
test('格式符合通过', () => {
  assert.equal(qualityGate('{"a":1}' + 'x'.repeat(20), { mustMatch: /^\{/ }).pass, true);
});

test('预算内可降', () => {
  assert.equal(canFallback(10, 5, 20), true);
});
test('超预算不可降', () => {
  assert.equal(canFallback(18, 5, 20), false);
});
test('非法参数不可降', () => {
  assert.equal(canFallback(0, -1, 20), false);
});

test('统计降级原因', () => {
  const s = reasonStats([{ reason: 'timeout' }, { reason: 'timeout' }, { reason: 'rate_limited' }]);
  assert.equal(s[0].reason, 'timeout');
  assert.equal(s[0].n, 2);
});
test('空日志返回空', () => {
  assert.deepEqual(reasonStats([]), []);
});
