#!/usr/bin/env node
// 重放入口：node contextcost/src/run-replay.mjs [请求数]
// 同一串请求连续重放两次，校验 resultHash 一致，并把报告写到 artifacts/
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { DEFAULT_CONFIG } from './config.mjs';
import { makeTrace, replay, knowledgePrefixPlan } from './replay.mjs';
import { breakEvenHits } from './cache.mjs';

const n = Number(process.argv[2] ?? 40);
const trace = makeTrace(n);

const run1 = replay(trace, DEFAULT_CONFIG);
const run2 = replay(trace, DEFAULT_CONFIG);
const deterministic = run1.resultHash === run2.resultHash;

const report = {
  generatedAt: 'deterministic', // 不含墙钟，保证文件内容也可复现
  requests: n,
  deterministic,
  fingerprint: run1.fingerprint,
  resultHash: run1.resultHash,
  budget: budgetSummary(DEFAULT_CONFIG),
  totals: run1.totals,
  breakEven: run1.breakEven,
  cacheBreakEvenHits: breakEvenHits(
    DEFAULT_CONFIG.prefixEconomics.writeSurcharge,
    DEFAULT_CONFIG.prefixEconomics.readFactor,
  ),
  prefixPlan: knowledgePrefixPlan(trace, DEFAULT_CONFIG),
  perRequest: run1.results,
};

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, '..', '..', 'artifacts');
mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, 'contextcost-report.json');
writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n');

printSummary(report, outFile);
if (!deterministic) process.exitCode = 1;

function budgetSummary(cfg) {
  const sysLen = Math.ceil([...cfg.systemPrompt.text].filter((ch) => /[一-鿿]/.test(ch)).length);
  const input = cfg.model.contextWindow - cfg.model.maxOutput - sysLen - cfg.model.margin;
  return {
    formula: 'inputBudget = contextWindow - maxOutput - systemTokens - margin',
    contextWindow: cfg.model.contextWindow,
    maxOutput: cfg.model.maxOutput,
    systemTokens: sysLen,
    margin: cfg.model.margin,
    inputBudget: input,
    shares: {
      userQuestion: Math.floor(input * cfg.shares.user),
      retrieval: Math.floor(input * cfg.shares.retrieval),
      history: Math.floor(input * cfg.shares.history),
    },
  };
}

function printSummary(r, file) {
  const t = r.totals;
  console.log(`请求数: ${t.requests}`);
  console.log(`确定性重放: ${r.deterministic ? 'PASS（两次 resultHash 一致）' : 'FAIL'}`);
  console.log(`输入 token/请求: 治理后 ${Math.round(t.managedInputTokens / t.requests)} vs 基线 ${Math.round(t.baselineInputTokens / t.requests)}`);
  console.log(`缓存 token 命中率: ${(t.tokenHitRate * 100).toFixed(1)}%（读 ${t.cacheReadTokens} / 写 ${t.cacheWriteTokens}）`);
  console.log(`升档率: ${(t.escalationRate * 100).toFixed(1)}%，盈亏阈值 e*=${(r.breakEven.threshold * 100).toFixed(1)}%`);
  console.log(`总成本: 治理 ${t.managedCost.toFixed(4)} vs 基线 ${t.baselineCost.toFixed(4)}，省 ${t.savingsPct.toFixed(1)}%`);
  console.log(`报告: ${file}`);
}
