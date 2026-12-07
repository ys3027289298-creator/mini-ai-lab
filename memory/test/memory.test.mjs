
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize, createStore, classifyStability, createTieredMemory } from '../src/memory.mjs';

test('归一化去空白与大小写', () => {
  assert.equal(normalize('  A  b '), 'a b');
});
test('空内容拒绝', () => {
  assert.equal(createStore().write('  ').reason, 'empty');
});
test('重复写入被强化', () => {
  const s = createStore();
  s.write('x');
  assert.equal(s.write('X').reinforced, true);
});
test('归一化后视为同一条', () => {
  const s = createStore();
  s.write('a  b');
  s.write('A B');
  assert.equal(s.size, 1);
});
test('无查询时按新鲜度排序', () => {
  let t = 0;
  const s = createStore({ now: () => t });
  s.write('old');
  t = 5000;
  s.write('new');
  assert.equal(s.recall(null, 1)[0].text, 'new');
});
test('含查询词才召回', () => {
  const s = createStore();
  s.write('用户喜欢深色主题');
  s.write('服务器在东京');
  assert.equal(s.recall('深色').length, 1);
});
test('不相关的不召回', () => {
  const s = createStore();
  s.write('abc');
  assert.equal(s.recall('xyz').length, 0);
});
test('topK 限制条数', () => {
  const s = createStore();
  for (const x of ['a1', 'a2', 'a3']) s.write(x);
  assert.equal(s.recall('a', 2).length, 2);
});
test('命中次数提高分数', () => {
  const s = createStore();
  s.write('target');
  s.write('other');
  s.write('target');
  assert.ok(s.recall('target')[0].score > 0);
});
test('容量满时淘汰', () => {
  const s = createStore({ limit: 2 });
  s.write('a'); s.write('b'); s.write('c');
  assert.equal(s.size, 2);
});
test('淘汰返回被清掉的键', () => {
  const s = createStore();
  s.write('a');
  assert.deepEqual(s.evict(1), ['a']);
});
test('久未使用的先被淘汰', () => {
  let t = 0;
  const s = createStore({ now: () => t });
  s.write('first');
  t = 1000;
  s.write('second');
  assert.deepEqual(s.evict(1), ['first']);
});

// ---------- 长期记忆 / 会话记忆分层 ----------
test('稳定过敏史判长期', () => {
  assert.equal(classifyStability('我对青霉素过敏，有过敏史'), 'long');
});
test('稳定偏好与地址判长期', () => {
  assert.equal(classifyStability('我喜欢深色主题，收货地址是杭州市西湖区'), 'long');
});
test('临时诉求判会话', () => {
  assert.equal(classifyStability('我这次要退款，这单今天处理'), 'session');
});
test('显式 scope 覆盖自动判定', () => {
  assert.equal(classifyStability('随便聊聊', { hint: 'long' }), 'long');
  assert.equal(classifyStability('我的过敏史', { hint: 'session' }), 'session');
});
test('无稳定信号默认留会话，避免长期膨胀', () => {
  assert.equal(classifyStability('今天天气怎么样'), 'session');
});

test('分层记忆：过敏史进长期、临时退款进当前会话', () => {
  const m = createTieredMemory();
  const a = m.remember('我对青霉素过敏，以前吃阿莫西林起过皮疹。', { sessionId: 's1' });
  const b = m.remember('我这次要退款，订单 ORD1，今天就要处理。', { sessionId: 's1' });
  assert.equal(a.scope, 'long');
  assert.equal(b.scope, 'session');
  assert.equal(m.long.size, 1);
  assert.equal(m.session('s1').size, 1);
});

test('新会话清会话记忆但长期保留，可跨会话召回', () => {
  const m = createTieredMemory();
  m.remember('我对青霉素过敏。', { sessionId: 's1' });
  m.remember('这单我要退货。', { sessionId: 's1' });
  assert.equal(m.endSession('s1'), true);
  assert.equal(m.sessionCount, 0);
  const hits = m.recall('阿莫西林过敏能吃吗', { sessionId: 's2' });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].scope, 'long');
  assert.ok(hits[0].text.includes('青霉素过敏'));
});

test('同一会话内长期与会话记忆合并召回', () => {
  const m = createTieredMemory();
  m.remember('我偏好短信通知。', { sessionId: 's1' });
  m.remember('我这次要改手机号。', { sessionId: 's1' });
  const hits = m.recall('改手机号和通知偏好', { sessionId: 's1', topK: 5 });
  const scopes = hits.map((h) => h.scope).sort();
  assert.deepEqual(scopes, ['long', 'session']);
});

test('store.all 返回全部条目供外部打分', () => {
  const s = createStore();
  s.write('a'); s.write('b');
  assert.equal(s.all().length, 2);
});
