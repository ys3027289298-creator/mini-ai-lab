// rerank 确定性验收 + 效果损失容忍度验证
// 运行：node rerank/scripts/verify-determinism.mjs（或 npm run verify:rerank）
//
// 做四件事：
// 1. 题目验收口径：同一批查询重排两次 → 顺序完全相同；
//    候选按并发召回的各种乱序传入 → 顺序仍相同；
// 2. 复现旧路径（采样未关 + Math.random）的抖动，作为对照证据；
// 3. 在固定种子的标注基准上对比 贪心确定性 / 旧采样 / 用户分桶 三种策略的
//    NDCG@10（相关性）与 top5 来源数（多样性）；
// 4. 用 eval 的损失预算门禁校验：确定性方案相对采样基线的相对损失 ≤ 20%。
// 结果写入 artifacts/rerank-verification.json，任一硬验收失败则退出码 1。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  deterministicSort, sampleRanking, rerank, rerankBatch, batchOrderKeys,
  createRng, bucketSeed, bucketedRanking,
} from '../src/rerank.mjs';
import { ndcgAtK, passesLossBudget, relativeQualityDrop } from '../../eval/src/eval.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const outPath = resolve(root, 'artifacts/rerank-verification.json');
const BUDGET = 0.2; // 题目给定容忍度：两成

// 确定性 LCG（与 dataset.split 同风格），保证脚本每次跑出同样的基准
function lcg(seed) {
  let h = seed >>> 0;
  return () => {
    h = (Math.imul(h, 1103515245) + 12345) >>> 0;
    return h / 4294967296;
  };
}

function fisherYates(arr, seed) {
  const a = [...arr];
  const rnd = lcg(seed);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
  if (!ok) process.exitCode = 1;
}

// ---------- 1. 验收批次：含同分、数字 id、字符串 id、无稳定 id 条目 ----------
const acceptBatch = [
  {
    id: 'q1', userId: 'u-a',
    candidates: [
      { id: 'd1', source: 'search', score: 0.9 },
      { id: 'd2', source: 'vector', score: 0.9 },
      { id: 'd3', source: 'search', score: 0.8 },
      { title: '无稳定id的内容A', source: 'graph', score: 0.8 },
      { id: 'd4', source: 'popular', score: 0.7 },
    ],
  },
  {
    id: 'q2', userId: 'u-b',
    candidates: [
      { id: 'x9', source: 'vector', score: 0.5 },
      { id: 'x1', source: 'search', score: 0.5 },
      { title: '条目-阿尔法', source: 'graph', score: 0.5 },
      { title: '条目-贝塔', source: 'graph', score: 0.5 },
      { id: 'x2', source: 'popular', score: 0.4 },
    ],
  },
  {
    id: 'q3',
    candidates: [
      { id: 100, source: 's', score: 1 },
      { id: 2, source: 's', score: 1 },
      { id: 1, source: 's', score: 1 },
    ],
  },
  {
    id: 'q4',
    candidates: [
      { title: '纯内容-甲', body: '甲的正文', source: 'graph', score: 0.6 },
      { title: '纯内容-乙', body: '乙的正文', source: 'graph', score: 0.6 },
      { title: '纯内容-丙', body: '丙的正文', source: 'graph', score: 0.6 },
    ],
  },
];

const runA = batchOrderKeys(acceptBatch);
const runB = batchOrderKeys(acceptBatch);
check('同一批查询重排两次顺序完全相同', JSON.stringify(runA) === JSON.stringify(runB),
  `${acceptBatch.length} 条查询 / ${acceptBatch.reduce((n, q) => n + q.candidates.length, 0)} 个候选`);

const baselineKeys = JSON.stringify(runA);
let shuffleRounds = 30;
let shuffleOk = true;
for (let round = 0; round < shuffleRounds; round++) {
  const shuffled = acceptBatch.map((q, qi) => ({
    ...q,
    candidates: fisherYates(q.candidates, 4242 + round * 131 + qi * 17),
  }));
  if (JSON.stringify(batchOrderKeys(shuffled)) !== baselineKeys) { shuffleOk = false; break; }
}
check(`候选经 ${shuffleRounds} 轮并发式乱序传入，顺序保持不变`, shuffleOk);

// 纯无 id 批次单独验
const keylessBatch = [{ id: 'k1', candidates: [
  { title: 'A', score: 1 }, { title: 'B', score: 1 }, { title: 'C', score: 1 }, { title: 'D', score: 0.9 },
] }];
const k1 = batchOrderKeys(keylessBatch);
const k2 = batchOrderKeys(keylessBatch.map((q) => ({ ...q, candidates: fisherYates(q.candidates, 7) })));
check('无稳定 id 数据：内容指纹 tie-break 可复现且乱序不变', JSON.stringify(k1) === JSON.stringify(k2));

// bucketed 模式：同用户重复一致 + 跨用户差异
const bucketBatch = [{ id: 'explore', candidates: Array.from({ length: 8 }, (_, i) => ({ id: `e${i}`, score: 1 })) }];
const bucketRepeatOk = Array.from({ length: 20 }, (_, u) => {
  const opts = { mode: 'bucketed', diversify: false, temperature: 1, userId: `user-${u}`, queryId: 'explore' };
  const a = rerankBatch(bucketBatch, opts)[0].keys;
  const b = rerankBatch(bucketBatch, opts)[0].keys;
  return JSON.stringify(a) === JSON.stringify(b);
}).every(Boolean);
check('bucketed 模式：20 个用户各自重复重排顺序一致', bucketRepeatOk);
const bucketOrders = new Set();
for (let u = 0; u < 120; u++) {
  bucketOrders.add(JSON.stringify(rerankBatch(bucketBatch, { mode: 'bucketed', diversify: false, temperature: 1, userId: `user-${u}`, queryId: 'explore' })[0].keys));
}
check('bucketed 模式：跨用户产生不同顺序（随机性显式分桶）', bucketOrders.size >= 5, `120 个用户出现 ${bucketOrders.size} 种顺序`);

// ---------- 2. 旧路径抖动证据（采样未关 + Math.random） ----------
const jitterQueries = acceptBatch.slice(0, 2).concat([
  { id: 'j1', candidates: Array.from({ length: 16 }, (_, i) => ({ id: `j${i}`, score: 1 - (i % 5) * 0.15 })) },
]);
let pairs = 0, fullEqual = 0, top1Agree = 0;
for (const q of jitterQueries) {
  for (let t = 0; t < 60; t++) {
    const a = sampleRanking(q.candidates, { temperature: 1, rng: Math.random }).map((x) => x.id);
    const b = sampleRanking(q.candidates, { temperature: 1, rng: Math.random }).map((x) => x.id);
    pairs++;
    if (JSON.stringify(a) === JSON.stringify(b)) fullEqual++;
    if (a[0] === b[0]) top1Agree++;
  }
}
const jitter = {
  pairs,
  fullOrderEqualRate: fullEqual / pairs,
  top1AgreeRate: top1Agree / pairs,
};
console.log(`\n[旧路径对照] Math.random 采样连续两次：完整顺序一致率 ${jitter.fullOrderEqualRate.toFixed(3)}，首位一致率 ${jitter.top1AgreeRate.toFixed(3)}（${pairs} 对）`);
check('旧采样路径确实产生请求间抖动（对照证据，非目标状态）', jitter.fullOrderEqualRate < 0.05);

// ---------- 3. 固定种子标注基准：NDCG@10 + top5 来源多样性 ----------
const N_Q = 40, N_CAND = 24, K = 10, DIVERSITY_K = 5;
const SOURCES = ['search', 'vector', 'graph', 'popular', 'fresh'];
const bench = [];
for (let q = 0; q < N_Q; q++) {
  const rnd = lcg(20261202 + q * 7919);
  const candidates = [];
  const relevance = {};
  for (let i = 0; i < N_CAND; i++) {
    const grade = Math.floor(rnd() * 4); // 真实相关等级 0-3
    const score = Math.round((grade + (rnd() - 0.5) * 0.6) * 2) / 2; // 模型分=相关+噪声，0.5 量化制造同分
    const source = SOURCES[Math.floor(rnd() * SOURCES.length)];
    const id = `q${q}-d${i}`;
    candidates.push({ id, source, score });
    relevance[id] = grade;
  }
  bench.push({ id: `bench-q${q}`, candidates, relevance });
}

function mean(values) { return values.reduce((a, b) => a + b, 0) / values.length; }
function ndcgOf(ids, rel) { return ndcgAtK(ids, rel, K); }
function sourceCoverage(ids, items) {
  const byId = new Map(items.map((x) => [x.id, x]));
  return new Set(ids.slice(0, DIVERSITY_K).map((id) => byId.get(id)?.source)).size;
}

// 策略 A：确定性贪心 + tie-break（关采样，模型分直接排序）
const detGreedy = bench.map((q) => {
  const ranked = deterministicSort(q.candidates, { scoreKey: 'score' });
  const ids = ranked.map((x) => x.id);
  return { ndcg: ndcgOf(ids, q.relevance), cov: sourceCoverage(ids, q.candidates) };
});
const detGreedyNdcg = mean(detGreedy.map((r) => r.ndcg));
const detGreedyCov = mean(detGreedy.map((r) => r.cov));

// 策略 A'：仓库默认全链路（确定性 + 多样性惩罚）
const detPipe = bench.map((q) => {
  const ranked = rerank(q, q.candidates, { mode: 'deterministic', diversify: { penalty: 0.5 } });
  const ids = ranked.map((x) => x.id);
  return { ndcg: ndcgOf(ids, q.relevance), cov: sourceCoverage(ids, q.candidates) };
});
const detPipeNdcg = mean(detPipe.map((r) => r.ndcg));
const detPipeCov = mean(detPipe.map((r) => r.cov));

// 策略 B：旧采样基线（固定种子估计期望指标；多种温度）
const STOCH_RUNS = 30;
function stochasticPolicy(temperature) {
  const perQuery = bench.map((q, qi) => {
    const ndcgs = [], covs = [];
    for (let r = 0; r < STOCH_RUNS; r++) {
      const rng = createRng(900001 + qi * 100003 + r * 97 + Math.round(temperature * 100));
      const ids = sampleRanking(q.candidates, { scoreKey: 'score', temperature, rng }).map((x) => x.id);
      ndcgs.push(ndcgOf(ids, q.relevance));
      covs.push(sourceCoverage(ids, q.candidates));
    }
    return { ndcg: mean(ndcgs), cov: mean(covs) };
  });
  return { ndcg: mean(perQuery.map((r) => r.ndcg)), cov: mean(perQuery.map((r) => r.cov)) };
}
const stoch1 = stochasticPolicy(1.0);
const stoch07 = stochasticPolicy(0.7);
const stoch15 = stochasticPolicy(1.5);

// 策略 C：用户分桶探索（40 个用户桶，逐条目哈希噪声，可复现且桶内稳定）
const USERS = 40;
const bucketPerQuery = bench.map((q, qi) => {
  const ndcgs = [], covs = [];
  for (let u = 0; u < USERS; u++) {
    const seed = bucketSeed({ userId: `bench-user-${u}`, queryId: q.id, salt: 'verify-v1' });
    const ids = bucketedRanking(q.candidates, { seed, temperature: 1, scoreKey: 'score' }).map((x) => x.id);
    ndcgs.push(ndcgOf(ids, q.relevance));
    covs.push(sourceCoverage(ids, q.candidates));
  }
  return { ndcg: mean(ndcgs), cov: mean(covs) };
});
const bucketNdcg = mean(bucketPerQuery.map((r) => r.ndcg));
const bucketCov = mean(bucketPerQuery.map((r) => r.cov));

console.log('\n[效果基准] 40 查询 × 24 候选，NDCG@10（越高越好）/ top5 来源数（多样性）');
const rows = [
  ['确定性贪心+tie-break（新默认核心）', detGreedyNdcg, detGreedyCov],
  ['确定性全链路（+多样性惩罚，仓库默认）', detPipeNdcg, detPipeCov],
  ['旧采样 T=0.7（30 种子均值）', stoch07.ndcg, stoch07.cov],
  ['旧采样 T=1.0（30 种子均值，对照基线）', stoch1.ndcg, stoch1.cov],
  ['旧采样 T=1.5（30 种子均值）', stoch15.ndcg, stoch15.cov],
  [`用户分桶探索 T=1.0（${USERS} 用户均值）`, bucketNdcg, bucketCov],
];
for (const [name, ndcg, cov] of rows) {
  console.log(`  ${name.padEnd(42)} NDCG@10=${ndcg.toFixed(4)}  sources@5=${cov.toFixed(3)}`);
}

// ---------- 4. 20% 损失容忍度门禁 ----------
const gates = [
  ['确定性贪心 vs 采样 T=1.0', stoch1.ndcg, detGreedyNdcg],
  ['确定性全链路 vs 采样 T=1.0（上线默认配置）', stoch1.ndcg, detPipeNdcg],
  ['确定性全链路 vs 采样 T=1.5（高随机基线）', stoch15.ndcg, detPipeNdcg],
  ['用户分桶 vs 采样 T=1.0（探索模式代价）', stoch1.ndcg, bucketNdcg],
];
const gateResults = gates.map(([name, base, cand]) => {
  const drop = relativeQualityDrop(base, cand);
  const pass = passesLossBudget(base, cand, BUDGET);
  console.log(`\n[容忍度] ${name}: 基线=${base.toFixed(4)} 新方案=${cand.toFixed(4)} 相对变化=${(drop * 100).toFixed(1)}% 预算≤${BUDGET * 100}% → ${pass ? 'PASS' : 'FAIL'}`);
  check(`损失预算门禁：${name}`, pass, `相对损失 ${(drop * 100).toFixed(1)}%`);
  return { name, baseline: base, candidate: cand, relativeDrop: drop, budget: BUDGET, pass };
});

const report = {
  generatedAt: new Date().toISOString(),
  acceptance: {
    batchRepeatEqual: JSON.stringify(runA) === JSON.stringify(runB),
    shuffleRounds,
    shuffleInvariant: shuffleOk,
    keylessFingerprintStable: JSON.stringify(k1) === JSON.stringify(k2),
    bucketPerUserStable: bucketRepeatOk,
    bucketDistinctOrdersAcrossUsers: bucketOrders.size,
  },
  legacyJitter: jitter,
  benchmark: {
    queries: N_Q, candidatesPerQuery: N_CAND, k: K, stochasticRuns: STOCH_RUNS, users: USERS,
    policies: Object.fromEntries(rows.map(([name, ndcg, cov]) => [name, { ndcgAtK: ndcg, sourcesAt5: cov }])),
  },
  lossBudget: { budgetRelativeDrop: BUDGET, gates: gateResults },
  checks,
  allPassed: checks.every((c) => c.ok),
};

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log(`\n报告已写入 ${outPath}`);
console.log(`总计 ${checks.length} 项检查，${checks.filter((c) => c.ok).length} 通过，${checks.filter((c) => !c.ok).length} 失败`);
if (!report.allPassed) process.exit(1);
