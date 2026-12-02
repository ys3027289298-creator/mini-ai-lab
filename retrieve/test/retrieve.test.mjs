
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rrf, weighted, dedupe, withFallback, stampVersion, byActiveVersion, isAvailable, pendingSync, recall, staleRatio } from '../src/retrieve.mjs';

const NOW = Date.parse('2026-12-03T00:00:00Z');
const docs = [
  { id: 'old', version: 'v1', effectiveAt: '2025-01-01', text: '旧政策：报销上限 300 元' },
  { id: 'new', version: 'v2', effectiveAt: '2026-11-01', text: '新政策：报销上限 500 元' },
  { id: 'future', version: 'v2', effectiveAt: '2027-01-01', text: '尚未生效' },
];

test('入库时打版本标记和生效时间', () => {
  const d = stampVersion({ id: 'x' }, 'v2', { effectiveAt: '2026-12-01' });
  assert.equal(d.version, 'v2');
  assert.equal(d.effectiveAt, '2026-12-01');
});
test('只保留当前生效版本', () => {
  assert.deepEqual(byActiveVersion(docs, 'v2').map((d) => d.id), ['new', 'future']);
});
test('未指定当前版本不召回', () => {
  assert.deepEqual(byActiveVersion(docs, undefined), []);
});
test('按生效时间判定可用', () => {
  assert.equal(isAvailable(docs[0], NOW), true);
  assert.equal(isAvailable(docs[1], NOW), true);
  assert.equal(isAvailable(docs[2], NOW), false);
});
test('未到生效时间不可用，哪怕已入库', () => {
  assert.equal(isAvailable({ effectiveAt: '2027-01-01' }, NOW), false);
});
test('过了失效时间不可用', () => {
  assert.equal(isAvailable({ effectiveAt: '2025-01-01', expiresAt: '2026-12-01' }, NOW), false);
});
test('时间乱填按不可用', () => {
  assert.equal(isAvailable({ effectiveAt: 'not-a-date' }, NOW), false);
});
test('只看生效时间，不看入库时间', () => {
  // 生效时间已过、入库时间还没到，仍算可用
  const d = { effectiveAt: '2026-11-01', ingestedAt: '2027-01-01' };
  assert.equal(isAvailable(d, NOW), true);
});

test('版本过滤发生在排序之前：旧版高分也挤不掉新版', () => {
  const scored = [
    { ...docs[0], score: 0.99, id: 'old' },
    { ...docs[1], score: 0.2, id: 'new' },
  ];
  const r = recall(scored, { currentVersion: 'v2', now: NOW, scoreOf: (d) => d.score });
  assert.deepEqual(r.map((d) => d.id), ['new']);
  assert.equal(staleRatio(r, 'v2'), 0);
});
test('旧版本不进候选集', () => {
  const r = recall(docs, { currentVersion: 'v2', now: NOW });
  assert.deepEqual(r.map((d) => d.id), ['new']);
});
test('先全量召回再过滤会混进旧版，这是反例', () => {
  const all = byActiveVersion(docs, undefined); // 不传当前版本时什么都不召回
  assert.equal(all.length, 0);
  // 反例：不按版本定候选集，全量结果里三个版本混在一起
  const unfiltered = docs;
  assert.equal(staleRatio(unfiltered, 'v2'), 1 / 3);
});

test('已生效但没入库的文档列为待同步', () => {
  const pending = pendingSync([...docs, { id: 'p', version: 'v2', effectiveAt: '2026-12-01' }], ['old', 'new'], NOW, { currentVersion: 'v2' });
  assert.deepEqual(pending.map((d) => d.id), ['p']);
});
test('未入库的新版本列为待同步，未生效的不算', () => {
  const pending = pendingSync(docs, ['old'], NOW, { currentVersion: 'v2' });
  assert.deepEqual(pending.map((d) => d.id), ['new']);
});
test('同步延迟下答案为空：生效了但索引里还没有', () => {
  const online = [{ id: 'p', version: 'v2', effectiveAt: '2026-12-01' }];
  const r = recall(online, { currentVersion: 'v2', now: NOW, indexedIds: [] });
  assert.equal(r.length, 0); // 空回答，而不是版本过滤失效拿旧版
  assert.deepEqual(pendingSync(online, ['old'], NOW, { currentVersion: 'v2' }).map((d) => d.id), ['p']);
});
test('同一批问句重放两次召回稳定', () => {
  const pool = docs.map((d) => ({ ...d, score: 0.5 }));
  const a = recall(pool, { currentVersion: 'v2', now: NOW, scoreOf: (d) => d.score });
  const b = recall(pool, { currentVersion: 'v2', now: NOW, scoreOf: (d) => d.score });
  assert.deepEqual(a.map((d) => d.id), b.map((d) => d.id));
});
test('已是旧版本的不算待同步', () => {
  const pending = pendingSync(docs, [], NOW, { currentVersion: 'v3' });
  assert.equal(pending.length, 0);
});
test('索引 id 过滤只留已入库的', () => {
  const r = recall(docs, { currentVersion: 'v2', now: NOW, indexedIds: ['new'] });
  assert.deepEqual(r.map((d) => d.id), ['new']);
});

test('rrf 高位更优', () => {
  const r = rrf([['a', 'b'], ['a']]);
  assert.equal(r[0].id, 'a');
});
test('rrf 多路都出现的加分', () => {
  const r = rrf([['a'], ['a'], ['b']]);
  assert.ok(r[0].score > r[1].score);
});
test('rrf 空输入返回空', () => {
  assert.deepEqual(rrf([]), []);
});
test('加权融合按权重', () => {
  const r = weighted(
    [[{ id: 'a', score: 1 }], [{ id: 'b', score: 1 }]],
    [0.9, 0.1]
  );
  assert.equal(r[0].id, 'a');
});
test('缺少分数不崩', () => {
  const r = weighted([[{ id: 'a' }]], [1]);
  assert.equal(r[0].id, 'a');
});
test('去重保留首次', () => {
  const r = dedupe([{ id: 1, s: 'x' }, { id: 1, s: 'y' }]);
  assert.equal(r.length, 1);
  assert.equal(r[0].s, 'x');
});
test('自定义 key 去重', () => {
  const r = dedupe([{ u: 'a' }, { u: 'a' }], (x) => x.u);
  assert.equal(r.length, 1);
});
test('有结果不用兜底', () => {
  assert.deepEqual(withFallback([{ id: 1 }], [{ id: 0 }]), [{ id: 1 }]);
});
test('无结果用兜底', () => {
  assert.deepEqual(withFallback([], [{ id: 0 }]), [{ id: 0 }]);
});
test('null 也走兜底', () => {
  assert.deepEqual(withFallback(null, 'fb'), 'fb');
});
