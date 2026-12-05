
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createToolbox } from '../src/tool.mjs';

test('注册工具', () => {
  const t = createToolbox();
  assert.equal(t.register('add', { run: async () => 1 }).ok, true);
});
test('重复注册被拒', () => {
  const t = createToolbox();
  t.register('a', { run: async () => 1 });
  assert.equal(t.register('a', { run: async () => 2 }).reason, 'duplicate');
});
test('调用成功', async () => {
  const t = createToolbox();
  t.register('add', { run: async ({ a, b }) => a + b });
  assert.equal((await t.call('add', { a: 1, b: 2 })).value, 3);
});
test('未知工具', async () => {
  assert.equal((await createToolbox().call('x', {})).reason, 'unknown_tool');
});
test('必填参数缺失', async () => {
  const t = createToolbox();
  t.register('f', { schema: { q: { required: true } }, run: async () => 1 });
  assert.equal((await t.call('f', {})).reason, 'missing:q');
});
test('类型不符', async () => {
  const t = createToolbox();
  t.register('f', { schema: { n: { type: 'number' } }, run: async () => 1 });
  assert.equal((await t.call('f', { n: 'x' })).reason, 'type:n');
});
test('失败可重试', async () => {
  const t = createToolbox();
  let n = 0;
  t.register('f', { run: async () => { if (n++ < 2) throw new Error('flaky'); return 'ok'; } });
  assert.equal((await t.call('f', {}, { maxRetry: 3 })).value, 'ok');
});
test('重试用尽失败', async () => {
  const t = createToolbox();
  t.register('f', { run: async () => { throw new Error('bad'); } });
  assert.equal((await t.call('f', {}, { maxRetry: 1 })).reason, 'failed');
});
test('记忆记录调用', async () => {
  const t = createToolbox();
  t.register('f', { run: async () => 1 });
  await t.call('f', {});
  assert.equal(t.memory().length, 1);
});
test('recall 取最近几条', async () => {
  const t = createToolbox();
  t.register('f', { run: async () => 1 });
  for (let i = 0; i < 5; i++) await t.call('f', { i });
  assert.equal(t.recall(2).length, 2);
});
