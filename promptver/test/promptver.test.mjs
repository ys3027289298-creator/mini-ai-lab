
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/promptver.mjs';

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
