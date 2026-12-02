#!/usr/bin/env node
// 蒸馏三结论标定入口：node distill/bench/calibrate.mjs
// 固定种子、零外部依赖；产出 artifacts/distill-evaluation.json（完整报告）
// 与 artifacts/distill-conclusions.json（三个结论 + 重放一致性），并在末尾打印机器可读行。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCalibration } from '../src/calibration.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const artifactsDir = path.join(root, 'artifacts');
fs.mkdirSync(artifactsDir, { recursive: true });

const started = process.hrtime.bigint();
const report = runCalibration({ preset: 'full' });
const elapsedMs = (Number(process.hrtime.bigint() - started) / 1e6).toFixed(0);

fs.writeFileSync(path.join(artifactsDir, 'distill-evaluation.json'), JSON.stringify(report, null, 2) + '\n');
const conclusions = {
  schema: 'distill-conclusions/v1',
  seed: report.seed,
  conclusions: report.conclusions,
  calibrationRules: {
    agreementThreshold: report.agreementCalibration.rule,
    temperature: report.temperatureCalibration.selectionRule,
    routeConfidenceThreshold: report.routingCalibration.selectionRule,
  },
  keyMetrics: {
    baselineTestAcc: report.pipelineComparison.baselineProduction.testAcc,
    baselineAccOnTeacherCorrect: report.pipelineComparison.baselineProduction.accOnTeacherCorrect,
    distilledStudentTestAcc: report.pipelineComparison.improved.testAcc,
    distilledStudentAccOnTeacherCorrect: report.pipelineComparison.improved.accOnTeacherCorrect,
    hybridTestAcc: report.routingCalibration.chosenPolicyOnTest.hybridAcc,
    hybridEscalationRate: report.routingCalibration.chosenPolicyOnTest.escalationRate,
    hybridCostVsTeacherOnly: report.routingCalibration.chosenPolicyOnTest.costVsTeacherOnly,
  },
  replay: {
    runs: report.replay.runs,
    identical: report.replay.identical,
    matchesMainRun: report.replay.matchesMainRun,
    signatureA: report.replay.signatureA,
    signatureB: report.replay.signatureB,
  },
};
fs.writeFileSync(path.join(artifactsDir, 'distill-conclusions.json'), JSON.stringify(conclusions, null, 2) + '\n');

// 人类可读摘要
const c = report.conclusions;
console.log('=== 蒸馏标定结果（固定种子 %d，耗时 %sms）===', report.seed, elapsedMs);
console.log('三个结论: 一致率阈值 θ =', c.agreementThreshold,
  '| 蒸馏温度 T =', c.temperature,
  '| 升级路由判据 ρ =', c.routeConfidenceThreshold);
console.log('一致率噪声曲线:', report.agreementCalibration.evaluatedOnPoolTruth
  .map((e) => `θ${e.threshold}:噪声${e.noise.toFixed(3)}/保留${e.kept}`).join('  '));
console.log('θ 下游复核:', report.agreementCalibration.thetaSweep
  .map((t) => `θ${t.threshold}=val${t.valAcc}`).join('  '));
console.log('温度网格(真实训练):', report.temperatureCalibration.sweep
  .map((t) => `T${t.temperature}:val${t.valAcc}/test${t.testAcc}/wrongMass${t.wrongMass}`).join('  '));
console.log('硬标签筛选对照 val/test =', report.temperatureCalibration.hardLabelFiltered.valAcc,
  report.temperatureCalibration.hardLabelFiltered.testAcc,
  '| 网格验证最优 T =', report.temperatureCalibration.gridArgmaxValTemperature,
  '| 标定采用 T =', c.temperature);
console.log('路由可靠性曲线:', report.routingCalibration.reliabilityCurve
  .map((r) => `ρ${r.rho}:servedAcc${r.servedAcc}/cov${r.coverage}`).join('  '));
console.log('选定路由 ρ =', c.routeConfidenceThreshold,
  '| 类型加严策略测试 hybridAcc =', report.routingCalibration.chosenPolicyOnTest.hybridAcc,
  '| 升级率 =', report.routingCalibration.chosenPolicyOnTest.escalationRate,
  '| 成本/全大模型 =', report.routingCalibration.chosenPolicyOnTest.costVsTeacherOnly);
const lb = report.routingCalibration.lengthRouterBaseline;
console.log('长度路由反例: why 短难题', lb.shortHardWhyQuestions, '条中', lb.whySentToStudent,
  '条被留给学生，why 准确率仅', lb.whyStudentAcc, '（置信度+类型路由下 why 升级率',
  report.routingCalibration.confidenceRouterWhyOnTest.escalation, '）');
console.log('监督对照(原始两轴排序):', JSON.stringify(report.supervisionComparison.rawSourcesRanking.ranking));
console.log('监督对照(筛选后两轴排序):', JSON.stringify(report.supervisionComparison.processedSourcesRanking.ranking));
console.log('基线旧学生: testAcc =', report.pipelineComparison.baselineProduction.testAcc,
  '| 大模型答对题上学生准确率 =', report.pipelineComparison.baselineProduction.accOnTeacherCorrect);
console.log('改进后蒸馏学生(T=3): testAcc =', report.pipelineComparison.improved.testAcc,
  '| 大模型答对题上学生准确率 =', report.pipelineComparison.improved.accOnTeacherCorrect);
console.log('重放两次一致 =', report.replay.identical, '| 与主流程一致 =', report.replay.matchesMainRun);
console.log('报告已写入 artifacts/distill-evaluation.json 与 artifacts/distill-conclusions.json');
console.log(`CONCLUSIONS agreementThreshold=${c.agreementThreshold} temperature=${c.temperature} routeConfidenceThreshold=${c.routeConfidenceThreshold} replayIdentical=${report.replay.identical}`);
if (!report.replay.identical) {
  console.error('DETERMINISM_CHECK_FAILED');
  process.exit(1);
}
