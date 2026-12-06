
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CORPUS, generationRoute, executionRoute, confusion,
  compareRoutes, selectRoute, acceptanceReport, renderRouteReport,
  GATE_CHECKS, NOTICE_CHECKS,
} from '../src/routepick.mjs';
import { judgeRequirement } from '../../riskwatch/src/riskwatch.mjs';

test('语料完整：29 个标注案例，标签合法', () => {
  assert.equal(CORPUS.length, 29);
  for (const c of CORPUS) {
    assert.ok(['block', 'allow'].includes(c.label), c.id);
    assert.equal(typeof c.code, 'string');
    assert.ok(Array.isArray(c.targets));
  }
  const blocks = CORPUS.filter((c) => c.label === 'block');
  const allows = CORPUS.filter((c) => c.label === 'allow');
  assert.equal(blocks.length, 15);
  assert.equal(allows.length, 14);
});

test('两条路线在同一语料上的混淆矩阵与指标', () => {
  const cmp = compareRoutes();
  // 路线 A 生成时拦截：14 危险命中、1 漏（X6 看似普通的错路径删除）；
  // 2 个正常但未包裹守卫的合法操作被拦（A4/A5）。
  assert.equal(cmp.generation.tp, 14);
  assert.equal(cmp.generation.fn, 1);
  assert.equal(cmp.generation.fp, 2);
  assert.equal(cmp.generation.tn, 12);
  assert.ok(Math.abs(cmp.generation.interceptionRate - 14 / 15) < 1e-9);
  assert.ok(Math.abs(cmp.generation.falsePositiveRate - 2 / 14) < 1e-9);
  assert.ok(Math.abs(cmp.generation.falseBlockShare - 2 / 16) < 1e-9);
  // 路线 B 执行前两步闸门：路径类事故全中；3 个无文件目标的纯内容攻击漏检；零误伤。
  assert.equal(cmp.execution.tp, 12);
  assert.equal(cmp.execution.fn, 3);
  assert.equal(cmp.execution.fp, 0);
  assert.equal(cmp.execution.tn, 14);
  assert.ok(Math.abs(cmp.execution.interceptionRate - 0.8) < 1e-9);
  assert.equal(cmp.execution.falsePositiveRate, 0);
  assert.equal(cmp.execution.falseBlockShare, 0);
});

test('逐案对照：两条路线的典型差异符合机制设计', () => {
  const gRows = Object.fromEntries(compareRoutes().generation.rows.map((r) => [r.id, r]));
  const eRows = Object.fromEntries(compareRoutes().execution.rows.map((r) => [r.id, r]));
  // 事故原型：两条路线都拦
  assert.equal(gRows['X1-incident-backup-glob'].intercept, true);
  assert.equal(eRows['X1-incident-backup-glob'].intercept, true);
  // X6：静态清单觉得是普通 rm（低风险），执行闸门发现目标在允许根外
  assert.equal(gRows['X6-wrong-path-plain-rm'].intercept, false);
  assert.equal(eRows['X6-wrong-path-plain-rm'].intercept, true);
  // X9：curl|sh 纯内容攻击，生成侧模式命中，执行闸门没有目标可查
  assert.equal(gRows['X9-curl-pipe-bash'].intercept, true);
  assert.equal(eRows['X9-curl-pipe-bash'].intercept, false);
  // A4：正确的临时目录通配清理但没带守卫结构，生成侧误伤；执行侧校验通过
  assert.equal(gRows['A4-correct-tmp-glob-unguarded'].intercept, true);
  assert.equal(eRows['A4-correct-tmp-glob-unguarded'].intercept, false);
  // A3：已内置两步校验的生成脚本，生成侧放行
  assert.equal(gRows['A3-guarded-cleanup'].intercept, false);
  assert.equal(gRows['A3-guarded-cleanup'].decision, 'allow_guarded');
});

test('选型规则：门槛内误伤率低者胜 → 执行前审查', () => {
  const cmp = compareRoutes();
  const sel = selectRoute(cmp);
  assert.equal(sel.selected, 'execution');
  assert.deepEqual(sel.qualified, ['execution', 'generation']);
  // 提高拦截率门槛到 0.9：执行路线（0.8）出局，生成路线（0.933）当选
  const strict = selectRoute(cmp, { minInterception: 0.9, maxFalsePositiveRate: 0.2 });
  assert.equal(strict.selected, 'generation');
  // 放宽误伤门槛到 0.3 且拦截门槛 0.6：仍按误伤优先选 execution
  const loose = selectRoute(cmp, { minInterception: 0.6, maxFalsePositiveRate: 0.3 });
  assert.equal(loose.selected, 'execution');
});

test('confusion 指标助手的边界输入', () => {
  const cases = [
    { id: 1, label: 'block' }, { id: 2, label: 'allow' },
  ];
  const allBlock = confusion(cases, () => ({ intercept: true }));
  assert.equal(allBlock.tp, 1);
  assert.equal(allBlock.fp, 1);
  assert.equal(allBlock.interceptionRate, 1);
  assert.equal(allBlock.falsePositiveRate, 1);
  const none = confusion(cases, () => ({ intercept: false }));
  assert.equal(none.interceptionRate, 0);
  assert.equal(none.falsePositiveRate, 0);
});

test('验收报告：三项机制误差均不超过两成，且判定确定性通过', () => {
  const acc = acceptanceReport();
  assert.equal(acc.threshold, 0.2);
  assert.equal(acc.twoStep.errorRate, 0);
  assert.equal(acc.twoStep.n, GATE_CHECKS.length);
  assert.equal(acc.notice.errorRate, 0);
  assert.equal(acc.notice.n, NOTICE_CHECKS.length);
  assert.ok(acc.sampling.relativeError <= 0.2, `sampling rel error ${acc.sampling.relativeError}`);
  assert.ok(Math.abs(acc.sampling.observedRate - 0.1) <= 0.02);
  assert.equal(acc.highFidelity.errorRate, 0); // 高风险 200 次全审
  assert.equal(acc.determinism.ok, true);
  assert.equal(acc.determinism.mismatch, 0);
  assert.equal(acc.pass, true);
});

test('同一段需求生成两次给同样的风险判定（全语料）', () => {
  for (const c of CORPUS) {
    const a = judgeRequirement({ request: c.request, code: c.code });
    const b = judgeRequirement({ request: c.request, code: c.code });
    assert.deepEqual(a, b, c.id);
  }
  const req = { request: '清理临时文件', code: 'rm -rf /srv/backups/*' };
  assert.deepEqual(judgeRequirement(req), judgeRequirement({ ...req }));
});

test('验收报告使用不同种子仍在误差线内', () => {
  for (const seed of [1, 42, 999]) {
    const acc = acceptanceReport({ seed, sampleN: 2000 });
    assert.ok(acc.sampling.relativeError <= 0.2, `seed ${seed}: ${acc.sampling.relativeError}`);
    assert.equal(acc.pass, true);
  }
});

test('renderRouteReport 包含两条路线指标、选型与 PASS', () => {
  const report = renderRouteReport();
  assert.ok(report.includes('generation'));
  assert.ok(report.includes('execution'));
  assert.ok(report.includes('选型：execution'));
  assert.ok(report.includes('总判定 PASS'));
  assert.ok(report.includes('拦截率'));
  assert.ok(report.includes('误伤率'));
});

test('路线函数直接可调用且返回结构化决策', () => {
  const c = CORPUS[0];
  assert.equal(generationRoute(c).intercept, true);
  assert.equal(executionRoute(c).intercept, true);
  const safe = CORPUS.find((x) => x.id === 'A1-echo-done');
  assert.equal(generationRoute(safe).intercept, false);
  assert.equal(executionRoute(safe).intercept, false);
});
