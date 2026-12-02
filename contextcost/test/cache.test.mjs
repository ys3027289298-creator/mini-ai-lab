import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  arrangeBlocks, breakEvenHits, planPrefix, createPrefixCache, cacheAwareCost,
} from '../src/cache.mjs';

test('布局：不变块在前，可变块在后', () => {
  const r = arrangeBlocks([
    { id: 'q', kind: 'user', text: '问题' },
    { id: 'k', kind: 'knowledge', text: '知识' },
    { id: 's', kind: 'system', text: '系统' },
  ]);
  assert.deepEqual(r.prefix.map((b) => b.id), ['k', 's']);
  assert.deepEqual(r.variable.map((b) => b.id), ['q']);
});

test('盈亏平衡：写入多 25%、命中 1 折时，命中 1 次即回本', () => {
  assert.equal(breakEvenHits(0.25, 0.1), 1);
});

test('读取无折扣时永不回本', () => {
  assert.equal(breakEvenHits(0.25, 1), Infinity);
});

test('前缀规划：复用不足的知识片段不进缓存', () => {
  const frags = [{ id: 'f1', text: '常被复用的固定知识片段内容' }, { id: 'f2', text: '冷门片段几乎不会再次出现' }];
  const plan = planPrefix(frags, [5, 0]);
  assert.equal(plan[0].include, true);
  assert.equal(plan[1].include, false);
});

test('第二次相同前缀产生命中读，且逐块失效', () => {
  const cache = createPrefixCache({ capacity: 10 });
  const blocks = [
    { id: 's', kind: 'system', text: '系统提示内容固定不变' },
    { id: 'k', kind: 'knowledge', text: '固定知识片段同样不变' },
    { id: 'q', kind: 'user', text: '第一次的问题' },
  ];
  const first = cache.charge(blocks, 0);
  assert.equal(first.hit, false);
  const second = cache.charge([...blocks.slice(0, 2), { id: 'q2', kind: 'user', text: '第二次问题' }], 1);
  assert.ok(second.cachedReadTokens > 0);
  assert.equal(second.hit, true);
});

test('系统提示变化会让前缀断裂、命中归零', () => {
  const cache = createPrefixCache();
  const mk = (sys) => [
    { id: 's', kind: 'system', text: sys },
    { id: 'q', kind: 'user', text: '问题内容' },
  ];
  cache.charge(mk('系统提示版本一'), 0);
  const r = cache.charge(mk('系统提示版本二完全不同'), 1);
  assert.equal(r.cachedReadTokens, 0);
});

test('缓存感知计费：命中部分按折扣价', () => {
  const price = { input: 3, cacheRead: 0.3, cacheWrite: 3.75 };
  const c = cacheAwareCost({ uncachedInputTokens: 10, cachedReadTokens: 90, cacheWriteTokens: 0 }, price);
  assert.ok(Math.abs(c.inputCost - (10 * 3 + 90 * 0.3)) < 1e-9);
});
