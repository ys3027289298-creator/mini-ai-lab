
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cosine, createSemanticCache, savedCost, cacheKey } from '../src/cache.mjs';

test('同向余弦 1', () => {
  assert.ok(Math.abs(cosine([1, 0], [2, 0]) - 1) < 1e-9);
});
test('正交余弦 0', () => {
  assert.equal(cosine([1, 0], [0, 1]), 0);
});
test('维度不符返回 null', () => {
  assert.equal(cosine([1], [1, 2]), null);
});
test('零向量返回 0', () => {
  assert.equal(cosine([0, 0], [1, 0]), 0);
});

test('相近查询命中', () => {
  const c = createSemanticCache({ threshold: 0.9 });
  c.store([1, 0, 0], 'answer');
  const r = c.lookup([1, 0.01, 0]);
  assert.equal(r.hit, true);
});
test('不相近不命中', () => {
  const c = createSemanticCache({ threshold: 0.99 });
  c.store([1, 0, 0], 'answer');
  assert.equal(c.lookup([0, 1, 0]).hit, false);
});
test('命中返回原值', () => {
  const c = createSemanticCache();
  c.store([1, 0], 42);
  assert.equal(c.lookup([1, 0]).value, 42);
});
test('统计命中率', () => {
  const c = createSemanticCache();
  c.store([1, 0], 'a');
  c.lookup([1, 0]); c.lookup([0, 1]);
  assert.equal(c.stats.hits, 1);
  assert.equal(c.stats.misses, 1);
});
test('超容量淘汰', () => {
  const c = createSemanticCache({ maxEntries: 2 });
  c.store([1, 0], 'a'); c.store([0, 1], 'b'); c.store([0, 0, 1], 'c');
  assert.equal(c.stats.size, 2);
});
test('按 key 失效', () => {
  const c = createSemanticCache();
  c.store([1, 0], 'a', 'doc1');
  c.store([0, 1], 'b', 'doc1');
  assert.equal(c.invalidate('doc1'), 2);
  assert.equal(c.stats.size, 0);
});
test('失效无关 key 不清', () => {
  const c = createSemanticCache();
  c.store([1, 0], 'a', 'doc1');
  assert.equal(c.invalidate('doc2'), 0);
});
test('节省成本计算', () => {
  assert.equal(savedCost(10, 0.5), 5);
});
test('非法参数返回 -1', () => {
  assert.equal(savedCost(-1, 1), -1);
});

// 缓存键组成：输入 + 模型标识
test('缓存键带模型标识', () => {
  assert.equal(cacheKey('q1', 'small'), 'small::q1');
  assert.equal(cacheKey('q1', 'big'), 'big::q1');
  assert.notEqual(cacheKey('q1', 'small'), cacheKey('q1', 'big'));
});
test('缓存键支持命名空间且缺模型退到 default', () => {
  assert.equal(cacheKey('q1', undefined, 'tenant1'), 'tenant1::default::q1');
  assert.equal(cacheKey('q1'), 'default::q1');
});

// 模型隔离：同一输入不同模型不串号
test('同输入在小模型空间命中，大模型空间不命中', () => {
  const c = createSemanticCache({ threshold: 0.9 });
  c.store([1, 0], 'small-answer', 'q1', 'small');
  const smallHit = c.lookup([1, 0], 'small');
  const bigMiss = c.lookup([1, 0], 'big');
  assert.equal(smallHit.hit, true);
  assert.equal(smallHit.value, 'small-answer');
  assert.equal(smallHit.model, 'small');
  assert.equal(bigMiss.hit, false);
});
test('同向量分别存两个模型，各取各的答案', () => {
  const c = createSemanticCache({ threshold: 0.9 });
  c.store([1, 0], 'small-answer', 'q1', 'small');
  c.store([1, 0], 'big-answer', 'q1', 'big');
  assert.equal(c.lookup([1, 0], 'small').value, 'small-answer');
  assert.equal(c.lookup([1, 0], 'big').value, 'big-answer');
  assert.equal(c.stats.size, 2);
});
test('不带模型的旧调用落在 default 空间，与具名空间隔离', () => {
  const c = createSemanticCache();
  c.store([1, 0], 'legacy');
  assert.equal(c.lookup([1, 0]).hit, true);
  assert.equal(c.lookup([1, 0], 'small').hit, false);
});
test('按 key+模型 只失效指定空间', () => {
  const c = createSemanticCache();
  c.store([1, 0], 'a', 'doc1', 'small');
  c.store([0, 1], 'b', 'doc1', 'big');
  assert.equal(c.invalidate('doc1', 'small'), 1);
  assert.equal(c.stats.size, 1);
  assert.equal(c.lookup([0, 1], 'big').hit, true);
});
test('只给 key 不给模型则清所有同名条目', () => {
  const c = createSemanticCache();
  c.store([1, 0], 'a', 'doc1', 'small');
  c.store([0, 1], 'b', 'doc1', 'big');
  assert.equal(c.invalidate('doc1'), 2);
});
