
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize, createStore } from '../src/memory.mjs';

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
