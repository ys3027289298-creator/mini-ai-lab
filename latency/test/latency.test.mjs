
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { budget, breakdown, shouldAbort, withinSLO } from '../src/latency.mjs';

test('总延迟等于首字加生成', () => {
  const b = budget({ ttftMs: 200, tokensPerSec: 50, maxTokens: 100 });
  assert.equal(b.genMs, 2000);
  assert.equal(b.totalMs, 2200);
});
test('非法参数返回 null', () => {
  assert.equal(budget({ ttftMs: 200, tokensPerSec: 0, maxTokens: 10 }), null);
});
test('零 token 只算首字', () => {
  assert.equal(budget({ ttftMs: 200, tokensPerSec: 50, maxTokens: 0 }).totalMs, 200);
});

test('找出最长的一段', () => {
  assert.equal(breakdown({ queueMs: 10, ttftMs: 500, genMs: 100 }).dominant, 'ttft');
});
test('生成段可能是最长的', () => {
  assert.equal(breakdown({ queueMs: 0, ttftMs: 100, genMs: 2000 }).dominant, 'generate');
});
test('占比计算', () => {
  const r = breakdown({ queueMs: 0, ttftMs: 100, genMs: 100 });
  assert.equal(r.share, 0.5);
});

test('预算内不中断', () => {
  assert.equal(shouldAbort(100, 200).abort, false);
});
test('超预算中断', () => {
  assert.equal(shouldAbort(300, 200).abort, true);
});
test('远超预算标硬超时', () => {
  assert.equal(shouldAbort(500, 200).hard, true);
});
test('轻微超出不算硬超时', () => {
  assert.equal(shouldAbort(220, 200).hard, false);
});

test('全部达标', () => {
  assert.equal(withinSLO([100, 120, 130], 200).ok, true);
});
test('大量超时不达标', () => {
  assert.equal(withinSLO([500, 500, 100], 200).ok, false);
});
test('空样本不达标', () => {
  assert.equal(withinSLO([], 200).ok, false);
});
