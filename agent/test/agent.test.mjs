
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  plan, run, memoryWindow,
  recoveryPlan, compensationOrder, runRecoverable,
} from '../src/agent.mjs';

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

// ---- 失败恢复 ----

// 九个可补偿步骤，序号 0..8，每步耗时 1
const ninSteps = Array.from({ length: 9 }, (_, i) => ({ name: `s${i}`, compensate: async () => {} }));

test('默认重跑上限由人工介入成本定出为 3', () => {
  const p = recoveryPlan(ninSteps);
  assert.equal(p.maxRerunSteps, 3);
  assert.equal(p.baseDuration, 1);
  assert.equal(p.budget, 3.5);
});

test('检查点间隔不超过重跑上限', () => {
  const p = recoveryPlan(ninSteps);
  const cps = p.checkpoints;
  for (let i = 1; i < cps.length; i++) assert.ok(cps[i] - cps[i - 1] <= p.maxRerunSteps);
  // 0..9 每 3 步一刀：0,3,6,9
  assert.deepEqual(cps, [0, 3, 6, 9]);
});

test('不可补偿步骤两侧都落检查点，回滚不跨过去', () => {
  const steps = [
    { name: 'a', compensate: async () => {} },
    { name: 'a2', compensate: async () => {} },
    { name: 'pay' }, // 不可补偿
    { name: 'b', compensate: async () => {} },
  ];
  const p = recoveryPlan(steps);
  assert.ok(p.checkpoints.includes(2));
  assert.ok(p.checkpoints.includes(3));
  assert.equal(p.stats.nonCompensable, 1);
});

test('不可补偿步骤中位位置判前段/后段', () => {
  const early = recoveryPlan([{ name: 'x' }, ...ninSteps]);
  assert.equal(early.boundaryReason, 'non_compensable_early');
  const late = recoveryPlan([...ninSteps, { name: 'x' }]);
  assert.equal(late.boundaryReason, 'non_compensable_late');
});

test('长任务按耗时单独成段，不自动重跑', () => {
  const steps = [
    { name: 'a', compensate: async () => {} },
    { name: 'import', kind: 'batch', duration: 100, compensate: async () => {} },
    { name: 'b', compensate: async () => {} },
  ];
  const p = recoveryPlan(steps);
  assert.deepEqual(p.longKinds, ['batch']);
  assert.equal(p.longTaskPolicy, 'needs_human');
  // import 的两侧是检查点，b 不能把 import 卷进回滚
  assert.ok(p.checkpoints.includes(1));
  assert.ok(p.checkpoints.includes(2));
});

test('长任务失败直接转人工', async () => {
  const steps = [
    { name: 'a', compensate: async () => {} },
    { name: 'import', kind: 'batch', duration: 100, compensate: async () => {} },
  ];
  const r = await runRecoverable(steps, {
    invoke: async (name) => { if (name === 'import') throw new Error('boom'); return 1; },
  });
  assert.equal(r.reason, 'needs_human');
  assert.equal(r.failed, 'import');
});

test('短任务仍按步数走，不受长任务影响', () => {
  // 每步 10，人工介入 35，只够重跑 3 步
  const steps = Array.from({ length: 9 }, (_, i) => ({ name: `s${i}`, duration: 10, compensate: async () => {} }));
  const p = recoveryPlan(steps);
  assert.equal(p.maxRerunSteps, 3);
  assert.equal(p.budget, 35);
});

test('补偿顺序是唯一逆序', () => {
  const recs = [{ pos: 0, name: 'a' }, { pos: 1, name: 'b' }, { pos: 2, name: 'c' }];
  assert.deepEqual(compensationOrder(recs).map((x) => x.name), ['c', 'b', 'a']);
});

test('步骤表遍历顺序变化不影响补偿顺序', () => {
  const a = recoveryPlan(new Map([['a', { compensate: async () => {} }], ['b', { compensate: async () => {} }]]));
  const b = recoveryPlan(new Map([['b', { compensate: async () => {} }], ['a', { compensate: async () => {} }]]));
  assert.deepEqual(a.steps.map((s) => s.name), ['a', 'b']);
  assert.deepEqual(b.steps.map((s) => s.name), ['a', 'b']);
  assert.deepEqual(a.checkpoints, b.checkpoints);
});

test('显式 seq 排序优先于对象插入顺序', () => {
  const p = recoveryPlan(new Map([
    ['b', { seq: 2, compensate: async () => {} }],
    ['a', { seq: 1, compensate: async () => {} }],
  ]));
  assert.deepEqual(p.steps.map((s) => s.name), ['a', 'b']);
});

// 同一失败序列重放两次，补偿逆序必须一模一样
test('同一失败序列重放两次逆序一致', async () => {
  // 不给每步单独逆操作，统一走全局钩子，便于记录实际补偿顺序
  const steps = Array.from({ length: 9 }, (_, i) => ({ name: `s${i}` }));
  const play = async () => {
    const undone = [];
    let calls = 0;
    const r = await runRecoverable(steps, {
      invoke: async () => { if (++calls === 8) throw new Error('boom'); return 1; },
      compensate: async (rec) => { undone.push(rec.name); },
    });
    return { undone, reason: r.reason };
  };
  const first = await play();
  const second = await play();
  assert.deepEqual(first, second);
  // 第 8 次调用失败时已完成 s0..s6，最近检查点 6；只退 s6 一步
  assert.deepEqual(first.undone, ['s6']);
  assert.equal(first.reason, undefined);
});

test('失败回退到最近检查点并用该步自己的逆操作', async () => {
  const undone = [];
  let attempts = 0;
  const steps = Array.from({ length: 9 }, (_, i) => ({
    name: `s${i}`, compensate: async (rec) => { undone.push(`undo:${rec.name}`); },
  }));
  const r = await runRecoverable(steps, {
    // s2 只在第一次失败，之后正常，验证补偿后重跑能走通
    invoke: async (name) => { if (name === 's2' && attempts++ === 0) throw new Error('x'); return 1; },
  });
  assert.equal(r.ok, true);
  // s2 失败时已完成 s0,s1；最近检查点 0；逆序补 s1,s0
  assert.deepEqual(undone, ['undo:s1', 'undo:s0']);
});

test('持续失败用尽恢复次数后转人工，不会无限重跑', async () => {
  const undone = [];
  const steps = Array.from({ length: 6 }, (_, i) => ({ name: `s${i}`, compensate: async () => { undone.push(i); } }));
  let calls = 0;
  const r = await runRecoverable(steps, {
    // s1 永远失败
    invoke: async (name) => { calls++; if (name === 's1') throw new Error('x'); return 1; },
    maxRecoveries: 2,
    maxRerunSteps: 1,
  });
  assert.equal(r.reason, 'needs_human');
  assert.equal(r.failed, 's1');
  // 恢复次数有上限，调用次数不随重跑无限增长
  assert.ok(calls < 20);
  assert.equal(undone.length, 0); // 最近检查点在 s1 本身，回滚深度为 0
  assert.equal(r.undone, undefined);
});

test('空步骤表返回 empty', () => {
  assert.equal(recoveryPlan([]).reason, 'empty');
});

test('长短任务混排时各自算重跑上限', () => {
  // 快任务 1、慢任务 2，人工介入 3.5 个快任务
  const steps = [
    { name: 'f0', kind: 'fast', duration: 1, compensate: async () => {} },
    { name: 'f1', kind: 'fast', duration: 1, compensate: async () => {} },
    { name: 's0', kind: 'slow', duration: 2, compensate: async () => {} },
    { name: 's1', kind: 'slow', duration: 2, compensate: async () => {} },
  ];
  const p = recoveryPlan(steps);
  assert.equal(p.perKind.fast.maxRerun, 3);
  assert.equal(p.perKind.slow.maxRerun, 1);
  assert.deepEqual(p.longKinds, []);
});
