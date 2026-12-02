#!/usr/bin/env node
// 端到端运行：跑差距分解流水线，写出 JSON + Markdown 报告。
// 用法：
//   node evalgap/src/run-gap.mjs                 # 写到 artifacts/
//   node evalgap/src/run-gap.mjs --check          # 跑两次比对，验证确定性
//   node evalgap/src/run-gap.mjs --json /tmp/r.json --md /tmp/r.md
import { writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { runGapAnalysis, renderMarkdown } from './evalgap.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const argValue = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};

const report = runGapAnalysis();

if (args.includes('--check')) {
  const second = runGapAnalysis();
  if (JSON.stringify(report) !== JSON.stringify(second)) {
    console.error('DETERMINISM FAIL: 同一份评测两次结果不一致');
    process.exit(1);
  }
  console.log('DETERMINISTIC OK: runGapAnalysis() 两次序列化结果完全相同');
}

const jsonPath = argValue('--json', path.join(root, 'artifacts', 'eval-gap-report.json'));
const mdPath = argValue('--md', path.join(root, 'artifacts', 'eval-gap-report.md'));
await mkdir(path.dirname(jsonPath), { recursive: true });
await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
await writeFile(mdPath, renderMarkdown(report), 'utf8');

const a = report.anchors;
const pct = (x) => `${(x.score * 100).toFixed(1)}% (${x.correct}/${x.n})`;
console.log('=== 离线/线上差距分解 ===');
console.log(`原始固定单轮(含泄漏)  ${pct(a.rawFixedSingle)}`);
console.log(`剔除泄漏后单轮        ${pct(a.leakageControlledSingle)}`);
console.log(`多轮评测(带上下文)    ${pct(a.multiTurnWithContext)}`);
console.log(`线上抽样              ${pct(a.onlineSample)}`);
console.log(`多轮剥上下文对照      ${pct(a.multiTurnWithoutContext)}`);
console.log('--- 分解 ---');
for (const it of report.decomposition.items) {
  console.log(`  ${it.factor}: ${(it.delta * 100).toFixed(1)}pp`);
}
console.log(`  闭环误差 ${(report.decomposition.closureError * 100).toFixed(2)}pp, closed=${report.decomposition.closed}`);
console.log(`--- 泄漏检测 ---`);
console.log(`  主集 exact=${report.leakage.main.exactCount} near=${report.leakage.main.nearCount} flagged=${report.leakage.main.flaggedCount}`);
console.log(`  探针 exactRecall=${report.leakage.probe.exactCaught}/10 nearRecall=${report.leakage.probe.nearCaught}/40 falsePositive=${report.leakage.probe.falsePositives}/20`);
console.log(`--- 样本量 ---`);
console.log(`  n_min(delta=1pp,p=0.5,95%) = ${report.sampleSize.headline.n}`);
console.log(`--- 评测方式选择 ---`);
console.log(`  n=400   -> ${report.modeComparison.incidentN400.choice}`);
console.log(`  n=9604  -> ${report.modeComparison.recommendedN9604.choice}`);
console.log(`wrote ${jsonPath}`);
console.log(`wrote ${mdPath}`);
