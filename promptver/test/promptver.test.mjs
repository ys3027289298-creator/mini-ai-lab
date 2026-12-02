
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createRegistry,
  createConfigRegistry,
  BACKENDS,
  fnv1a,
  splitSections,
  changeUnits,
  recommendGranularity,
  versioningCost,
  createRng,
  replaySeed,
  sampleOnce,
  replayDistribution,
  tvd,
  replayConsistent,
} from '../src/promptver.mjs';

test('发布递增版本', () => {
  const r = createRegistry();
  assert.equal(r.publish('p', 'a').version, 1);
  assert.equal(r.publish('p', 'b').version, 2);
});
test('取最新版本', () => {
  const r = createRegistry();
  r.publish('p', 'a'); r.publish('p', 'b');
  assert.equal(r.get('p').content, 'b');
});
test('取指定版本', () => {
  const r = createRegistry();
  r.publish('p', 'a'); r.publish('p', 'b');
  assert.equal(r.get('p', 1).content, 'a');
});
test('不存在的版本返回 null', () => {
  assert.equal(createRegistry().get('p', 9), null);
});
test('历史不被覆盖', () => {
  const r = createRegistry();
  r.publish('p', 'a'); r.publish('p', 'b');
  assert.equal(r.count('p'), 2);
});
test('回滚激活旧版本', () => {
  const r = createRegistry();
  r.publish('p', 'a'); r.publish('p', 'b');
  r.activate('p', 1);
  assert.equal(r.current('p').content, 'a');
});
test('回滚不存在的版本被拒', () => {
  assert.equal(createRegistry().activate('p', 1).reason, 'not_found');
});
test('未激活时用最新', () => {
  const r = createRegistry();
  r.publish('p', 'a'); r.publish('p', 'b');
  assert.equal(r.current('p').content, 'b');
});

test('灰度 0 全用旧版', () => {
  const r = createRegistry();
  r.publish('p', 'old'); r.publish('p', 'new');
  for (let i = 0; i < 10; i++) assert.equal(r.pick('p', 'u' + i, { percent: 0 }).content, 'old');
});
test('灰度 100 全用新版', () => {
  const r = createRegistry();
  r.publish('p', 'old'); r.publish('p', 'new');
  for (let i = 0; i < 10; i++) assert.equal(r.pick('p', 'u' + i, { percent: 100 }).content, 'new');
});
test('只有一版时不分流', () => {
  const r = createRegistry();
  r.publish('p', 'only');
  assert.equal(r.pick('p', 'u1', { percent: 0 }).content, 'only');
});
test('无版本返回 null', () => {
  assert.equal(createRegistry().pick('nope', 'u'), null);
});

test('diff 报增删', () => {
  const r = createRegistry();
  const d = r.diff('a\nb', 'b\nc');
  assert.deepEqual(d.added, ['c']);
  assert.deepEqual(d.removed, ['a']);
});
test('diff 相同无差异', () => {
  const r = createRegistry();
  assert.deepEqual(r.diff('a', 'a'), { added: [], removed: [] });
});

// ---- 发布审计：线上行为由生效版本决定，版本号必须可追溯 ----
test('发布记录生效版本与内容指纹', () => {
  const r = createRegistry();
  r.publish('p', 'a'); r.publish('p', 'b');
  const rel = r.release('p', { version: 2, at: 100, actor: 'alice' });
  assert.equal(rel.ok, true);
  assert.equal(rel.version, 2);
  assert.equal(rel.hash, fnv1a('b'));
  assert.equal(r.current('p').version, 2);
});
test('发布日志按时间留痕，可回溯任意时刻的生效版本', () => {
  const r = createRegistry();
  r.publish('p', 'a'); r.publish('p', 'b');
  r.release('p', { version: 1, at: 1 });
  r.release('p', { version: 2, at: 2 });
  r.release('p', { version: 1, at: 3 }); // 回滚也要留痕
  const h = r.history('p');
  assert.deepEqual(h.map((x) => x.version), [1, 2, 1]);
  assert.equal(h[2].hash, fnv1a('a'));
});
test('发布不存在的版本被拒', () => {
  const r = createRegistry();
  assert.equal(r.release('p', { version: 9 }).reason, 'not_found');
});
test('只按最新发布而不记录时历史为空，无法定位', () => {
  const r = createRegistry();
  r.publish('p', 'a');
  assert.deepEqual(r.history('p'), []); // 没走 release 就没有审计记录
});

// ---- 两种管理方式对照 ----
test('代码模式不可热更且自带历史', () => {
  assert.equal(BACKENDS.code.hotReload, false);
  assert.equal(BACKENDS.code.builtinHistory, true);
});
test('配置中心可热切换但历史要自己建', () => {
  assert.equal(BACKENDS.configCenter.hotReload, true);
  assert.equal(BACKENDS.configCenter.builtinHistory, false);
});
test('配置中心热切换自动写发布日志', () => {
  const cr = createConfigRegistry({ now: (() => { let t = 10; return () => t++; })() });
  cr.publish('p', 'a'); cr.publish('p', 'b');
  const res = cr.activate('p', 1, { actor: 'ops' });
  assert.equal(res.ok, true);
  assert.equal(cr.current('p').content, 'a');
  assert.equal(cr.history('p').length, 1);
  assert.equal(cr.history('p')[0].actor, 'ops');
});
test('配置中心切换到不存在的版本被拒且不留痕', () => {
  const cr = createConfigRegistry();
  assert.equal(cr.activate('p', 5).ok, false);
  assert.equal(cr.history('p').length, 0);
});

// ---- 版本粒度 ----
test('按小节拆分提示词', () => {
  const secs = splitSections('## 角色\n你是助手\n## 规则\n不许迟到');
  assert.deepEqual(secs.map((s) => s.title), ['角色', '规则']);
});
test('整份粒度下任何改动都是 1 个版本单位', () => {
  assert.equal(changeUnits('a\nb', 'a\nc', { granularity: 'prompt' }), 1);
});
test('小节粒度只数真正变化的小节', () => {
  const before = '## 角色\n助手\n## 规则\n旧规则';
  const after = '## 角色\n助手\n## 规则\n新规则';
  assert.equal(changeUnits(before, after, { granularity: 'section' }), 1);
});
test('无改动返回 0 个版本单位', () => {
  assert.equal(changeUnits('same', 'same', { granularity: 'section' }), 0);
});
test('多小节局部改动建议按小节出版本', () => {
  const before = '## a\n1\n## b\n2\n## c\n3';
  const after = '## a\n1\n## b\nX\n## c\n3';
  assert.equal(recommendGranularity(before, after), 'section');
});
test('单小节改动建议整份粒度', () => {
  assert.equal(recommendGranularity('only', 'changed'), 'prompt');
});
test('细则越细版本条目越多，成本随小节数线性增长', () => {
  assert.equal(versioningCost(3, 2, { granularity: 'section' }), 6);
  assert.equal(versioningCost(3, 2, { granularity: 'prompt' }), 2);
});

// ---- 可重放：同一份提示词重放两次给同样的输出分布 ----
test('同种子随机序列完全一致', () => {
  const a = createRng(42), b = createRng(42);
  for (let i = 0; i < 10; i++) assert.equal(a(), b());
});
test('同版本重放抽样结果逐次相同', () => {
  const v = { name: 'p', version: 1, content: 'hi' };
  const choices = [{ value: 'x', weight: 1 }, { value: 'y', weight: 1 }];
  const r1 = sampleOnce(v, choices, { rng: createRng(replaySeed(v)) });
  const r2 = sampleOnce(v, choices, { rng: createRng(replaySeed(v)) });
  assert.deepEqual(r1, r2);
});
test('换版本种子必然变化', () => {
  const v1 = { name: 'p', version: 1, content: 'hi' };
  const v2 = { name: 'p', version: 2, content: 'hi!' };
  assert.notEqual(replaySeed(v1), replaySeed(v2));
});
test('重放分布两次一致（TVD 为 0）', () => {
  const v = { name: 'p', version: 1, content: 'hi' };
  const choices = [{ value: 'x', weight: 3 }, { value: 'y', weight: 1 }];
  const d1 = replayDistribution(v, choices, { n: 500 });
  const d2 = replayDistribution(v, choices, { n: 500 });
  assert.equal(tvd(d1, d2), 0);
  assert.ok(d1.x > d1.y);
});
test('重放一致性在两成容差内通过', () => {
  const v = { name: 'p', version: 1, content: 'hi' };
  const r = replayConsistent(v, [{ value: 'x', weight: 1 }, { value: 'y', weight: 1 }], { n: 400, tolerance: 0.2 });
  assert.equal(r.ok, true);
  assert.equal(r.gap, 0);
});
