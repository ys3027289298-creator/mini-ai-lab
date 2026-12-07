
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cosine, createSemanticCache, savedCost, createSessionCache } from '../src/cache.mjs';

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

// ---------- 会话级摘要缓存：键=会话编号，TTL 跟随会话 ----------
test('会话缓存未命中返回 hit:false', () => {
  const c = createSessionCache();
  assert.equal(c.get('s1').hit, false);
});
test('同一会话写入后命中并返回原值', () => {
  const c = createSessionCache({ now: () => 1000 });
  c.set('s1', { text: '摘要' }, { coversUpTo: 5 });
  const r = c.get('s1');
  assert.equal(r.hit, true);
  assert.equal(r.value.text, '摘要');
  assert.equal(r.entry.coversUpTo, 5);
});
test('不同会话键隔离', () => {
  const c = createSessionCache();
  c.set('s1', 'A');
  assert.equal(c.get('s2').hit, false);
  assert.equal(c.get('s1').value, 'A');
});
test('TTL 到期后取不出并被删除', () => {
  let t = 0;
  const c = createSessionCache({ ttlMs: 60000, now: () => t });
  c.set('s1', 'A');
  t = 59999;
  assert.equal(c.get('s1').hit, true);
  t = 60000;
  const r = c.get('s1');
  assert.equal(r.hit, false);
  assert.equal(r.expired, true);
  assert.equal(c.size, 0);
});
test('touch 续期让会话缓存跟随活跃会话', () => {
  let t = 0;
  const c = createSessionCache({ ttlMs: 1000, now: () => t });
  c.set('s1', 'A');
  t = 900;
  assert.equal(c.touch('s1'), true);
  t = 1500; // 相对写入已过期，但相对 touch 只过了 600
  assert.equal(c.get('s1').hit, true);
});
test('delete 与 sweep 清理', () => {
  let t = 0;
  const c = createSessionCache({ ttlMs: 100, now: () => t });
  c.set('s1', 'A'); c.set('s2', 'B');
  assert.equal(c.delete('s1'), true);
  t = 200;
  assert.equal(c.sweep(), 1);
  assert.equal(c.size, 0);
});
test('touch 不存在的会话返回 false', () => {
  assert.equal(createSessionCache().touch('nope'), false);
});
