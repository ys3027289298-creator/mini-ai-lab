
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plan, run, memoryWindow } from '../src/agent.mjs';

const tools = [
  { name: 'search', keywords: ['查', '找', '搜索'] },
  { name: 'calc', keywords: ['算', '多少'] },
];
test('按关键词选工具', () => {
  assert.deepEqual(plan('帮我查一下天气', tools), ['search']);
});
test('多个工具按分数排', () => {
  assert.deepEqual(plan('查并算一下', tools).length, 2);
});
test('无匹配返回空', () => {
  assert.deepEqual(plan('你好', tools), []);
});
test('空目标返回空', () => {
  assert.deepEqual(plan('', tools), []);
});

test('全部步骤成功', async () => {
  const r = await run(['a', 'b'], { invoke: async () => 1 });
  assert.equal(r.ok, true);
  assert.equal(r.used, 2);
});
test('失败重试后成功', async () => {
  let n = 0;
  const r = await run(['a'], { invoke: async () => { if (n++ === 0) throw new Error('x'); return 1; }, maxRetry: 1 });
  assert.equal(r.ok, true);
});
test('重试用尽失败', async () => {
  const r = await run(['a'], { invoke: async () => { throw new Error('bad'); }, maxRetry: 0 });
  assert.equal(r.reason, 'step_failed');
  assert.equal(r.failed, 'a');
});
test('步数上限', async () => {
  const r = await run(['a', 'b', 'c'], { invoke: async () => 1, maxSteps: 2 });
  assert.equal(r.reason, 'step_limit');
});
test('trace 记录每步', async () => {
  const r = await run(['a'], { invoke: async () => 1 });
  assert.equal(r.trace.length, 1);
});

test('记忆窗口保留最近', () => {
  const r = memoryWindow([{ summary: 'a' }, { summary: 'b' }, { text: 'c' }, { text: 'd' }], { keep: 2 });
  assert.equal(r.recent.length, 2);
  assert.equal(r.summary, 'a；b');
});
test('不足窗口全部保留', () => {
  const r = memoryWindow([{ text: 'a' }], { keep: 5 });
  assert.equal(r.recent.length, 1);
  assert.equal(r.summary, '');
});
test('非法输入返回空', () => {
  assert.deepEqual(memoryWindow(null), { recent: [], summary: '' });
});
