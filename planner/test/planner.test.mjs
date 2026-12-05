
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  toposort, budgetExceeded, loopDetected, shouldStop,
  granularityIssues, acceptanceFor, stepDone, idempotencyKey, resumeFrom,
  execute, choosePlanning, withinTolerance, replay,
} from '../src/planner.mjs';

test('无依赖保持原顺序', () => {
  const r = toposort([{ id: 'a' }, { id: 'b' }]);
  assert.deepEqual(r.order, ['a', 'b']);
});
test('依赖排在前', () => {
  const r = toposort([{ id: 'b', needs: ['a'] }, { id: 'a' }]);
  assert.deepEqual(r.order, ['a', 'b']);
});
test('缺失的依赖被忽略', () => {
  const r = toposort([{ id: 'a', needs: ['x'] }]);
  assert.deepEqual(r.order, ['a']);
});
test('环被检测出来', () => {
  const r = toposort([{ id: 'a', needs: ['b'] }, { id: 'b', needs: ['a'] }]);
  assert.deepEqual(r.cyclic.sort(), ['a', 'b']);
});
test('链式依赖正确排序', () => {
  const r = toposort([{ id: 'c', needs: ['b'] }, { id: 'b', needs: ['a'] }, { id: 'a' }]);
  assert.deepEqual(r.order, ['a', 'b', 'c']);
});
test('步数超预算', () => {
  assert.equal(budgetExceeded({ steps: 25, ms: 0 }).reason, 'steps');
});
test('时间超预算', () => {
  assert.equal(budgetExceeded({ steps: 1, ms: 90000 }).reason, 'time');
});
test('预算内返回剩余', () => {
  const r = budgetExceeded({ steps: 5, ms: 1000 }, { maxSteps: 20, maxMs: 60000 });
  assert.equal(r.remaining.steps, 15);
});
test('接近上限时比例高', () => {
  const r = budgetExceeded({ steps: 19, ms: 0 }, { maxSteps: 20, maxMs: 60000 });
  assert.ok(r.ratio > 0.9);
});
test('连续重复判为打转', () => {
  assert.equal(loopDetected(['a', 'a', 'a']).loop, true);
});
test('交替动作不算打转', () => {
  assert.equal(loopDetected(['a', 'b', 'a', 'b']).loop, false);
});
test('阈值可调', () => {
  assert.equal(loopDetected(['a', 'a'], { threshold: 2 }).loop, true);
});
test('目标达成要停', () => {
  assert.equal(shouldStop(true, 3).stop, true);
});
test('目标未达成继续', () => {
  assert.equal(shouldStop(false, 3).stop, false);
});

test('一步多个动作被标为太粗', () => {
  const issues = granularityIssues([{ id: 'a', actions: ['查数据', '整理成表'] }, { id: 'b', actions: ['写文件'] }]);
  assert.deepEqual(issues.map((x) => x.id), ['a']);
});
test('一步多个产出也被标为太粗', () => {
  const issues = granularityIssues([{ id: 'a', produces: ['rows', 'table'] }]);
  assert.equal(issues.length, 1);
});
test('一步一个动作一个结果不算粗', () => {
  assert.equal(granularityIssues([{ id: 'a', actions: ['查数据'], produces: ['rows'] }]).length, 0);
});

test('验收条件由下一步的输入反推', () => {
  const accept = acceptanceFor([
    { id: 'fetch', produces: ['rows'] },
    { id: 'tabulate', requires: ['rows'], produces: ['table'] },
  ]);
  assert.deepEqual(accept.get('fetch'), ['rows']);
  assert.deepEqual(accept.get('tabulate'), []);
});
test('显式 expect 与反推结果合并', () => {
  const accept = acceptanceFor([{ id: 'a', expect: ['x'], produces: ['y'] }, { id: 'b', requires: ['y'] }]);
  assert.deepEqual(accept.get('a').sort(), ['x', 'y']);
});

test('空结果没报错也不算完成', () => {
  assert.equal(stepDone([], []), false);
  assert.equal(stepDone(null, []), false);
  assert.equal(stepDone({}, ['rows']), false);
});
test('产出满足验收条件才算完成', () => {
  assert.equal(stepDone({ rows: [1, 2] }, ['rows']), true);
  assert.equal(stepDone({ rows: [] }, ['rows']), false);
});
test('无验收键时产出非空即可', () => {
  assert.equal(stepDone({ table: '<md/>' }, []), true);
});

test('幂等键由运行号和步骤号组成', () => {
  assert.equal(idempotencyKey('r1', 'fetch'), 'r1:fetch');
});

test('重试起点是失败那步', () => {
  assert.equal(resumeFrom(['a', 'b', 'c', 'd'], ['a', 'b']), 2);
});
test('全部完成时起点在末尾', () => {
  assert.equal(resumeFrom(['a', 'b'], ['a', 'b']), 2);
});

const fetchThenTabulate = () => [
  { id: 'fetch', produces: ['rows'] },
  { id: 'tabulate', requires: ['rows'], produces: ['table'] },
];

test('全部满足验收，结束原因是 goal_met', async () => {
  const r = await execute(fetchThenTabulate(), {
    invoke: (s) => (s.id === 'fetch' ? { rows: [1, 2] } : { table: '|1|2|' }),
  });
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'goal_met');
  assert.equal(r.used, 2);
});
test('空结果不报完成，报验收失败', async () => {
  const r = await execute(fetchThenTabulate(), { invoke: () => ({}) });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'acceptance_failed');
  assert.equal(r.failed, 'fetch');
});
test('预算耗尽与达成目标是两种结束原因', async () => {
  const r = await execute(fetchThenTabulate(), {
    maxSteps: 1,
    invoke: (s) => (s.id === 'fetch' ? { rows: [1] } : { table: 't' }),
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'budget_exhausted');
  assert.equal(r.by, 'steps');
  assert.notEqual(r.reason, 'goal_met');
});
test('失败后从断点续跑，已验收的步不重复执行', async () => {
  const calls = [];
  const invoke = (s) => {
    calls.push(s.id);
    if (s.id === 'tabulate' && calls.length === 2) throw new Error('boom');
    return s.id === 'fetch' ? { rows: [1] } : { table: 't' };
  };
  const first = await execute(fetchThenTabulate(), { invoke });
  assert.equal(first.reason, 'step_error');
  assert.equal(first.failed, 'tabulate');
  const second = await execute(fetchThenTabulate(), { invoke, checkpoint: first.checkpoint });
  assert.equal(second.ok, true);
  assert.deepEqual(calls, ['fetch', 'tabulate', 'tabulate']); // fetch 没有重跑
});
test('每步调用都带幂等键', async () => {
  const keys = [];
  await execute(fetchThenTabulate(), {
    runId: 'r9',
    invoke: (s, ctx) => {
      keys.push(ctx.idempotencyKey);
      return s.id === 'fetch' ? { rows: [1] } : { table: 't' };
    },
  });
  assert.deepEqual(keys, ['r9:fetch', 'r9:tabulate']);
});

test('需要可控时选预先规划', () => {
  assert.equal(choosePlanning({ needControl: 0.9, needAdapt: 0.1 }).pick, 'plan_ahead');
});
test('需要适应力时选边走边规划', () => {
  assert.equal(choosePlanning({ needControl: 0.1, needAdapt: 0.9 }).pick, 'reactive');
});
test('两种模式都按可控性和适应力各算一次分', () => {
  const { ranked } = choosePlanning({});
  assert.equal(ranked.length, 2);
  for (const r of ranked) {
    assert.ok('controllability' in r && 'adaptability' in r && 'score' in r);
  }
});

test('误差两成以内算校准', () => {
  assert.equal(withinTolerance(9, 10), true);
  assert.equal(withinTolerance(7, 10), false);
  assert.equal(withinTolerance(0, 0), true);
});

test('同一任务重放两次，步骤数与最终状态一致', async () => {
  const r = await replay(fetchThenTabulate(), {
    invoke: (s) => (s.id === 'fetch' ? { rows: [1, 2] } : { table: '|1|2|' }),
  });
  assert.equal(r.consistent, true);
  assert.equal(r.used, 2);
  assert.equal(r.reason, 'goal_met');
});
test('失败任务重放也一致', async () => {
  const r = await replay(fetchThenTabulate(), { invoke: () => ({}) });
  assert.equal(r.consistent, true);
  assert.equal(r.reason, 'acceptance_failed');
});
