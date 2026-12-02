
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cosine, createSemanticCache, savedCost, buildCacheKey, keyIncludesVersion, staleKeys, createPromptCache } from '../src/cache.mjs';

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

// ---- 缓存键是否包含版本号，决定失效范围 ----
test('缓存键包含版本号', () => {
  const key = buildCacheKey('greet', 3, 'q1');
  assert.equal(key, 'prompt:greet:v3:q1');
  assert.equal(keyIncludesVersion(key), true);
});
test('无版本号的键能被识别', () => {
  assert.equal(keyIncludesVersion('prompt:greet:q1'), false);
});
test('版本变化时只有不含版本号的键需要主动失效', () => {
  const keys = ['prompt:p:v1:q', 'prompt:p:v2:q', 'prompt:p:legacy'];
  assert.deepEqual(staleKeys(keys, { fromVersion: 1, toVersion: 2 }), ['prompt:p:legacy']);
});
test('版本未变不失效任何键', () => {
  assert.deepEqual(staleKeys(['prompt:p:legacy'], { fromVersion: 2, toVersion: 2 }), []);
});

test('同版本写入后可命中', () => {
  const pc = createPromptCache();
  pc.setVersion('p', 1);
  pc.put('p', [1, 0], 'ans');
  const r = pc.get('p', [1, 0]);
  assert.equal(r.hit, true);
  assert.equal(r.value, 'ans');
});
test('回滚后新版本算出的缓存不再被读到', () => {
  const pc = createPromptCache();
  pc.setVersion('p', 2);
  pc.put('p', [1, 0], 'new-answer');
  const rb = pc.rollback('p', 1);
  assert.equal(rb.invalidated, 1);
  const r = pc.get('p', [1, 0]);
  assert.equal(r.hit, false);
});
test('切回新版本后原条目重新命中', () => {
  const pc = createPromptCache();
  pc.setVersion('p', 2);
  pc.put('p', [1, 0], 'new-answer');
  pc.rollback('p', 1);
  pc.setVersion('p', 2);
  assert.equal(pc.get('p', [1, 0]).value, 'new-answer');
});
test('未设置版本不允许写入', () => {
  const pc = createPromptCache();
  assert.equal(pc.put('p', [1], 'x'), -1);
  assert.equal(pc.get('p', [1]).reason, 'no_version');
});
test('相同向量不同版本的条目互不串读', () => {
  const pc = createPromptCache();
  pc.setVersion('p', 1);
  pc.put('p', [1, 0], 'old');
  pc.setVersion('p', 2);
  pc.put('p', [1, 0], 'new');
  assert.equal(pc.get('p', [1, 0]).value, 'new');
  pc.setVersion('p', 1);
  assert.equal(pc.get('p', [1, 0]).value, 'old');
});
