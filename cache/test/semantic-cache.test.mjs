
// 语义缓存加固的自检：标定反解、策略分类、用户隔离、多轮上下文入键、
// 两种粒度对照、整批重放确定性，以及 bench 脚本端到端可复现。
// 运行：node --test cache/test/semantic-cache.test.mjs（或全仓 node --test）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import * as data from '../data/cache-cases.mjs';
import {
  sparseVector, sparseCosine, hashVector, fnv1a,
  calibrateThreshold, thresholdByTolerance, assertMonotone,
  classifyAnswer, cacheDecision, buildCacheKey, createVariableKeyCache,
  resolveContext, extractSlots, createSentenceCache, createEntityIntentCache,
  structuredGuard, runAllExperiments,
} from '../src/cache.mjs';
import { replayTwice, createNaiveReplay } from '../src/evaluation.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = join(HERE, '..');
const REPO_ROOT = join(CACHE_DIR, '..');

test('向量器：同一文本任意次得到同一特征与向量', () => {
  const a = sparseVector('iPhone 15 多少钱');
  const b = sparseVector('iPhone 15 多少钱');
  assert.deepEqual([...a.entries()], [...b.entries()]);
  assert.equal(hashVector('退货政策').length, 1024);
  assert.deepEqual(hashVector('退货政策'), hashVector('退货政策'));
  assert.equal(fnv1a('abc'), fnv1a('abc'));
});

test('向量器：等价改写近、实体不同的陷阱远', () => {
  const sim = (x, y) => sparseCosine(sparseVector(x), sparseVector(y));
  const equiv = sim('iPhone 15 多少钱', 'iPhone15 价格是多少');
  const diffEntity = sim('iPhone 15 多少钱', 'iPhone 16 多少钱');
  const diffIntent = sim('iPhone 15 多少钱', 'iPhone 15 现在有货吗');
  assert.ok(equiv > 0.8, `等价改写应高相似，实际 ${equiv}`);
  assert.ok(diffEntity < equiv - 0.2, `跨实体应明显更低，${diffEntity} vs ${equiv}`);
  assert.ok(diffIntent < 0.75, `同实体不同意图应被压到标定边界附近以下，实际 ${diffIntent}`);
});

test('标定：FPR 随阈值单调，给定容忍度反解可行边界', () => {
  const pairs = [
    { score: 0.98, equiv: true }, { score: 0.95, equiv: true }, { score: 0.9, equiv: true },
    { score: 0.99, equiv: false }, { score: 0.8, equiv: false }, { score: 0.7, equiv: false },
  ];
  const sweepTaus = [0.5, 0.6, 0.7, 0.8, 0.9, 0.99];
  assert.equal(assertMonotone(pairs, sweepTaus).ok, true);
  const r = calibrateThreshold(pairs, { tolerance: 0.01 });
  assert.ok(r.fpr <= 0.01 + 1e-12);
  assert.equal(r.nNeg, 3);
  // α 极小 → 必须拒绝全部非等价（阈值高于最高负例 0.99 的判定边界）
  const strict = calibrateThreshold(pairs, { tolerance: 0.001 });
  assert.equal(strict.fpr, 0);
  assert.ok(strict.threshold >= 0.99);
  // 容忍度越大，反解阈值不升高
  const byAlpha = thresholdByTolerance(pairs, [0.001, 0.01, 0.05]);
  assert.ok(byAlpha[0].threshold >= byAlpha[1].threshold);
  assert.ok(byAlpha[1].threshold >= byAlpha[2].threshold);
});

test('标定：真实数据集上推荐阈值落在稳定带且 FPR=0', () => {
  const r = runAllExperiments(data);
  const cal = r.calibration;
  assert.equal(cal.nPairs > 200, true);
  assert.ok(cal.recommendedThreshold >= 0.7 && cal.recommendedThreshold <= 0.75,
    `推荐 τ=${cal.recommendedThreshold} 超出锁定带`);
  const strictTier = cal.tiers.find((t) => t.tolerance === 0.001);
  assert.equal(strictTier.fpr, 0);
  // 旧的偏低固定阈值 0.80 在该分数尺度下仍有 ~90% TPR，但不做标定反解的依据
  assert.ok(cal.legacyLowThreshold.tpr > 0.9);
});

test('策略分类：19 个等价组标签与分类器规则全部一致', () => {
  for (const g of data.EQUIV_GROUPS) {
    const c = classifyAnswer({ text: g.variants[0], kind: g.kind, user: g.user, dependsOn: g.dep ? [g.dep] : [] });
    assert.equal(c.kind, g.kind, `${g.id} 分类应为 ${g.kind}，实际 ${c.kind}`);
    const d = cacheDecision(c, { allowVariableSnapshot: true });
    if (g.kind === 'pure_knowledge') assert.equal(d.mode, 'semantic');
    if (g.kind === 'realtime') assert.equal(d.mode, 'variable-key');
    if (g.kind === 'user_scoped') assert.equal(d.namespace.startsWith('user:'), true);
  }
  // 无标签时规则推断
  assert.equal(classifyAnswer({ text: '退货政策是什么' }).kind, 'pure_knowledge');
  assert.equal(classifyAnswer({ text: 'iPhone 15 现在有货吗' }).kind, 'realtime');
  assert.equal(classifyAnswer({ text: '我的订单到哪了', user: 'u-alice' }).kind, 'user_scoped');
  assert.equal(cacheDecision(classifyAnswer({ text: '库存还有多少' })).mode, 'live');
});

test('缓存键：确定性、排序无关，且随用户/上下文/变量变化', () => {
  const k1 = buildCacheKey({ user: 'u-a', intent: 'price', entities: ['@p:iphone15'], ctxFp: 'abcd', vars: { stock: 12, price: 5999 } });
  const k2 = buildCacheKey({ user: 'u-a', intent: 'price', entities: ['@p:iphone15'], ctxFp: 'abcd', vars: { price: 5999, stock: 12 } });
  assert.equal(k1, k2); // vars 插入顺序不影响
  assert.notEqual(k1, buildCacheKey({ user: 'u-b', intent: 'price', entities: ['@p:iphone15'], ctxFp: 'abcd', vars: { stock: 12, price: 5999 } }));
  assert.notEqual(k1, buildCacheKey({ user: 'u-a', intent: 'price', entities: ['@p:iphone16'], ctxFp: 'abcd', vars: { stock: 12, price: 5999 } }));
  assert.notEqual(k1, buildCacheKey({ user: 'u-a', intent: 'price', entities: ['@p:iphone15'], ctxFp: 'ffff', vars: { stock: 12, price: 5999 } }));
  assert.notEqual(k1, buildCacheKey({ user: 'u-a', intent: 'price', entities: ['@p:iphone15'], ctxFp: 'abcd', vars: { stock: 3, price: 5999 } }));
  assert.match(k1, /^semantic\|default\|u:u-a\|knowledge\|i:price\|e:@p:iphone15\|c:abcd\|v:/);
});

test('变量键缓存：依赖取值不同即换键，TTL 与主动失效生效', () => {
  let t = 1000;
  const vc = createVariableKeyCache({ now: () => t, ttlMs: 10_000 });
  const k = vc.set('rt:stock:@p:iphone15', { stock: 12 }, '库存 12');
  assert.equal(vc.get('rt:stock:@p:iphone15', { stock: 12 }).hit, true);
  assert.equal(vc.get('rt:stock:@p:iphone15', { stock: 5 }).hit, false); // 数据变了 → 键不同
  assert.equal(vc.get('rt:stock:@p:iphone15', { stock: 12 }).value, '库存 12');
  t += 11_000;
  assert.equal(vc.get('rt:stock:@p:iphone15', { stock: 12 }).hit, false); // 过期
  vc.set('rt:price:@p:iphone15', { price: 5999 }, '5999', { ttl: null });
  assert.equal(vc.invalidate('rt:price:@p:iphone15'), 1);
  assert.equal(vc.get('rt:price:@p:iphone15', { price: 5999 }).hit, false);
  assert.ok(k.includes('stock=12'));
});

test('多轮上下文：相同当前句、不同上文 → 不同指纹与指代实体', () => {
  const a = resolveContext(['iPhone 15 多少钱'], '那它有货吗');
  const b = resolveContext(['MacBook Air 多少钱'], '那它有货吗');
  assert.equal(a.resolvedEntities[0], '@p:iphone15');
  assert.equal(b.resolvedEntities[0], '@p:macbookair13');
  assert.notEqual(a.ctxFp, b.ctxFp);
  assert.match(a.contextText, /iPhone 15/);
  assert.equal(a.hasAnaphora, true);
  // 无历史的同句 → 同一指纹（确定性）
  const s1 = resolveContext([], '退货政策是什么');
  const s2 = resolveContext([], '退货政策是什么');
  assert.equal(s1.ctxFp, s2.ctxFp);
  // 当前句自带实体时以当前句为准（新话题）
  const c = resolveContext(['iPhone 15 多少钱'], 'iPhone 16 有货吗');
  assert.equal(c.resolvedEntities[0], '@p:iphone16');
});

test('整句缓存：阈值命中、用户命名空间硬隔离、统计正确', () => {
  const c = createSentenceCache({ threshold: 0.7 });
  c.store({ text: '退货政策是什么', value: '7 天无理由', answerId: 'a1', groupId: 'g1', user: '*' });
  c.store({ text: '我的订单到哪了', value: 'Alice 的 ORD-1', answerId: 'oa', user: 'u-alice' });
  assert.equal(c.lookup({ text: '退货规则是怎样的' }).hit, true);
  const alice = c.lookup({ text: '我的订单到哪了', user: 'u-alice' });
  assert.equal(alice.hit, true);
  assert.equal(alice.value, 'Alice 的 ORD-1');
  // Bob 看不到 Alice 的私有条目
  const bob = c.lookup({ text: '我的订单到哪了', user: 'u-bob' });
  assert.equal(bob.hit, false);
  // 全局知识对所有用户可见
  assert.equal(c.lookup({ text: '退货政策', user: 'u-bob' }).hit, true);
  assert.equal(c.stats.hits >= 3, true);
});

test('实体+意图缓存：同槽位改写命中，异实体/异意图不命中，抽取失败显式 miss', () => {
  const c = createEntityIntentCache();
  c.store({ text: 'iPhone 15 多少钱', value: '5999', answerId: 'p15', groupId: 'rt-price-iphone15' });
  c.store({ text: '退货政策是什么', value: 'policy', answerId: 'pol', groupId: 'kp-return-policy' });
  const r1 = c.lookup({ text: '苹果15现在售价多少' });
  assert.equal(r1.hit, true);
  assert.equal(r1.answerId, 'p15');
  const r2 = c.lookup({ text: 'iPhone 16 多少钱' });
  assert.equal(r2.hit, false);
  assert.equal(r2.reason, 'no_key');
  const r3 = c.lookup({ text: '退货流程是什么' });
  assert.equal(r3.hit, false); // 政策 vs 流程键不同
  const r4 = c.lookup({ text: '随便聊聊天气' });
  assert.equal(r4.hit, false);
  assert.equal(r4.reason, 'extraction_miss');
});

test('结构化守卫：多实体/多品牌/混合意图/裸指代一律拒绝', () => {
  assert.equal(structuredGuard('iPhone 15 和 iPhone 16 价格差多少', extractSlots('iPhone 15 和 iPhone 16 价格差多少')).reject, true);
  assert.equal(structuredGuard('MacBook 和 iPhone 哪个保修久', extractSlots('MacBook 和 iPhone 哪个保修久')).reject, true);
  const mixed = structuredGuard('苹果15的价格和库存', extractSlots('苹果15的价格和库存'));
  assert.equal(mixed.reject, true);
  assert.match(mixed.reason, /^mixed-intent/);
  const ana = structuredGuard('那它到底是退货还是换货', extractSlots('那它到底是退货还是换货'));
  assert.equal(ana.reject, true);
  assert.equal(ana.reason, 'unresolved-anaphora');
  assert.equal(structuredGuard('退货政策是什么', extractSlots('退货政策是什么')).reject, false);
});

test('端到端实验：推荐管线零错答、旧管线复现泄漏与串答、两次重放完全一致', () => {
  const r = runAllExperiments(data);
  assert.equal(r.conclusions.replayDeterministic, true);
  assert.equal(r.replay.hardened.determinism.equal, true);
  assert.equal(r.replay.naive.determinism.equal, true);
  assert.equal(r.replay.hardened.wrong, 0, '推荐管线不得有错答');
  assert.ok(r.replay.naive.wrong >= 3, `旧低阈值管线应复现事故错答，实际 ${r.replay.naive.wrong}`);
  // 数据泄漏反例：Bob 的「我的订单到哪了」在旧全局文本缓存命中 Alice 的答案
  const leak = r.replay.naiveDecisions.find((d) => d.id === 'ev-040');
  assert.ok(leak, '应包含 ev-040 泄漏事件');
  assert.equal(leak.user, 'u-bob');
  assert.equal(leak.matchedAnswerId, 'ans.order.alice.generic');
  assert.equal(leak.correct, false);
  // 推荐管线对同一事件按用户命名空间正确处理
  const hLeak = r.replay.hardenedDecisions.find((d) => d.id === 'ev-040');
  assert.equal(hLeak.correct, true);
  assert.equal(hLeak.matchedAnswerId, 'ans.order.bob.generic');
});

test('重放确定性：同一批问句用两个全新策略重放，判定数组 deepEqual', () => {
  const batch = data.buildReplayBatch();
  assert.equal(batch.length, 62);
  const twice = replayTwice(batch, () => createNaiveReplay(data, { threshold: 0.55 }));
  assert.equal(twice.equal, true);
  assert.equal(twice.hash1, twice.hash2);
  // 第二次独立重放的决策与第一次逐字段一致
  const again = replayTwice(batch, () => createNaiveReplay(data, { threshold: 0.55 }));
  assert.deepEqual(again.decisions, twice.decisions);
});

test('粒度对照：EI 正确命中率不低于整句、两者误命中为 0、裁决选 entity-intent', () => {
  const r = runAllExperiments(data);
  const g = r.granularity;
  assert.equal(g.sentence.falseHitRate, 0);
  assert.equal(g.entityIntent.falseHitRate, 0);
  assert.ok(g.entityIntent.hitRate >= g.sentence.hitRate,
    `EI ${g.entityIntent.hitRate} 应不低于整句 ${g.sentence.hitRate}`);
  assert.equal(g.ranking.byComplexity, 'sentence'); // 复杂度轴整句更省
  assert.equal(g.ranking.selectedPrimaryGranularity, 'entity-intent');
  assert.ok(g.ranking.rationale.length > 50);
});

test('多轮消融：指代碰撞对在上下文入键后各自命中正确实体答案', () => {
  const r = runAllExperiments(data);
  // collisionCheck.contextFps 恰好是三句完全相同的「那它有货吗」（alice-iphone15 / bob-mba / grace-mbp）
  const stockFollowups = r.multiTurn.collisionCheck.contextFps;
  assert.equal(stockFollowups.length, 3);
  assert.equal(stockFollowups.filter((c) => c.correct === true).length, 3);
  assert.equal(new Set(stockFollowups.map((c) => c.ctxFp)).size, 3); // 三种上下文三个指纹
  assert.deepEqual(stockFollowups.map((c) => c.resolved), [['@p:iphone15'], ['@p:macbookair13'], ['@p:macbookpro14']]);
  assert.equal(r.multiTurn.contextKeyedWrong, 0);
  assert.ok(r.multiTurn.hContextKeyedCorrect >= 0.7);
  // 近似式分量齐全且自洽
  assert.ok(r.multiTurn.contextReuseRatio >= 0.9);
  assert.equal(r.multiTurn.formulaPredictedMultiHit, Number((r.multiTurn.hSingleStandaloneCorrect * r.multiTurn.contextReuseRatio).toFixed(4)));
});

test('bench 脚本端到端可复现：退出码 0 且写出的证据 JSON 结论一致', () => {
  const bench = join(CACHE_DIR, 'bench', 'cache-calibrate.mjs');
  const out = join(REPO_ROOT, 'artifacts', 'cache-evaluation.json');
  execFileSync(process.execPath, [bench], { cwd: REPO_ROOT, stdio: 'pipe' });
  assert.equal(existsSync(out), true);
  const ev = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(ev.conclusions.replayDeterministic, true);
  assert.equal(ev.replay.hardened.wrong, 0);
  assert.equal(ev.granularity.ranking.selectedPrimaryGranularity, 'entity-intent');
  assert.ok(ev.calibration.recommendedThreshold > 0);
});
