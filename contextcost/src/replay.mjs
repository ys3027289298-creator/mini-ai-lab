//
// 确定性重放：同一串请求跑两次，token 与成本估算必须逐字节一致
// 无随机、无墙钟、无网络 —— 时间一律用请求序号
//

import { createHash } from 'node:crypto';
import {
  estimateTokens, blockCost, inputBudget, fitBlocks, scoreHistory, compareSlicers,
} from './budget.mjs';
import { createPrefixCache, cacheAwareCost, breakEvenHits, planPrefix } from './cache.mjs';
import { callWithEscalation, breakEvenEscalation } from './router.mjs';
import { costEnvelope } from './calibrate.mjs';

// 确定性伪随机（LCG），种子固定 → 合成流量可复现
export function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// 构造一串可复现的请求：长短混合、部分带指代、部分带代码/多步指令
// 知识语料库跨请求共享（同 id + 同文本），前缀缓存才有真实的复用对象
const QUERY_TEMPLATES = [
  '总结这份文档的结论',
  '对比两个方案的取舍并给出推荐',
  '按刚才那个改一下参数',
  '解释报错原因并给出修复步骤：1. 复现 2. 定位 3. 修复',
  '```python\ndef f(x):\n    return x\n``` 这个函数有什么问题',
  '上面提到的指标怎么算',
  '分析这段日志里最可能的瓶颈是什么',
  '简单确认一下就行',
];

export function makeTrace(n, { seed = 42, chunkCount = 16 } = {}) {
  const rnd = lcg(seed);
  const cjk = '文档片段内容说明指标与结论';

  // 固定共享语料：长短混合，id 与文本在所有请求间稳定
  const corpus = Array.from({ length: chunkCount }, (_, j) => {
    const size = 200 + Math.floor(rnd() * 600);
    const text = cjk.repeat(Math.ceil(size / cjk.length)).slice(0, size);
    return { id: `corpus:chunk:${j}`, kind: 'knowledge', text };
  });

  const trace = [];
  for (let i = 0; i < n; i++) {
    const q = QUERY_TEMPLATES[Math.floor(rnd() * QUERY_TEMPLATES.length)];
    // 同一语料，按请求给出不同相关度分（检索结果不同），但 id/文本不变 → 前缀可缓存
    const chunks = corpus.map((c) => ({ ...c, score: Math.round(rnd() * 100) / 100 }));
    const depth = Math.floor(rnd() * 8);
    const history = Array.from({ length: depth }, (_, h) => ({
      id: `req:${i}:hist:${h}`,
      kind: h % 3 === 0 ? 'knowledge' : 'history',
      text: (h % 2 === 0 ? '按刚才那个方案继续，' : '历史讨论的上下文要点，') + cjk.slice(0, 20 + h * 6),
    }));
    // 质量门用的离线标签：约 15% 预置为不达标，驱动升档
    const badGate = rnd() < 0.15;
    trace.push({
      id: `req:${i}`,
      query: { id: `req:${i}:q`, kind: 'user', text: q, priority: 100 },
      chunks,
      history,
      answer: badGate ? '太短' : '这是满足长度要求的完整回答，覆盖了问题要点并给出结论与依据。',
      outputTokens: 120 + Math.floor(rnd() * 240),
    });
  }
  return trace;
}

// 单次请求的完整治理流水线，返回确定性估算
function runOne(req, idx, ctx) {
  const { config, cache } = ctx;
  const sysTokens = estimateTokens(config.systemPrompt.text) + blockCost({ text: '' });
  const budget = inputBudget({
    contextWindow: config.model.contextWindow,
    maxOutput: config.model.maxOutput,
    systemTokens: sysTokens,
    margin: config.model.margin ?? 0,
  });

  // 历史按指代密度打分，不按轮数一刀切
  const scoredHistory = scoreHistory(req.history, req.query.text);

  // 切片策略对照（固定条数 vs token 预算），记录两个策略的利用率与召回损失
  const retrievalLimit = Math.floor(budget.inputBudget * config.shares.retrieval);
  const slicerReport = compareSlicers(req.chunks, { limit: retrievalLimit, k: config.fixedK });

  // 统一按优先级装入预算：用户问题必留 > 命中片段（相关度）> 历史（指代密度）
  // 系统提示是固定缓存前缀，不参与裁剪竞争；其余块在已扣除系统提示的 inputBudget 内装入
  const sysBlock = { id: 'sys', kind: 'system', text: config.systemPrompt.text, priority: 1000 };
  const competitors = [
    ...req.chunks.map((c) => ({ ...c, priority: 10 + (c.score ?? 0) })),
    ...scoredHistory.map((h) => ({ ...h, priority: 1 + (h.priority ?? 0) })),
    { ...req.query },
  ];
  const fit = fitBlocks(competitors, budget.inputBudget);
  const fitBlocksList = [sysBlock, ...fit.blocks];
  const inputTokens = sysTokens + fit.used;

  // 前缀缓存计费（系统提示 + 固定知识片段）
  const cacheSplit = cache.charge(fitBlocksList, idx);
  const cacheCost = cacheAwareCost(cacheSplit, config.price);

  // 分级路由 + 条件升档（成本按实际输入 token 与本次输出 token 计）
  const escalation = callWithEscalation({
    query: req.query.text,
    historyDepth: req.history.length,
    tiers: config.tiers,
    answer: req.answer,
    outputTokens: req.outputTokens,
    inputTokens,
    gate: config.gate,
  });

  // 不做任何治理的基线：整份文档全塞 + 直接最高档
  const baselineInput = sysTokens + req.chunks.reduce((a, c) => a + blockCost(c), 0) +
    req.history.reduce((a, h) => a + blockCost(h), 0) + blockCost(req.query);
  const topTier = [...config.tiers].sort((a, b) => b.rank - a.rank)[0];
  const baselineCost = topTier.inputPrice * baselineInput + topTier.outputPrice * req.outputTokens;

  return {
    id: req.id,
    inputTokens,
    baselineInput,
    utilization: round6(fit.utilization),
    dropped: fit.dropped.length,
    slicer: slicerReport,
    cache: cacheCost,
    cacheSplit: cacheCost.detail,
    routing: {
      complexity: escalation.complexity,
      escalated: escalation.escalated,
      finalTier: escalation.finalTier,
      trace: escalation.trace,
    },
    managedCost: round6(cacheCost.inputCost + escalation.cost),
    baselineCost: round6(baselineCost),
    envelope: costEnvelope(cacheCost.inputCost + escalation.cost, { tolerance: config.tolerance ?? 0.2 }),
  };
}

export function replay(trace, config) {
  const cache = createPrefixCache({ ttl: config.cache?.ttl ?? Infinity, capacity: config.cache?.capacity ?? 100 });
  const results = trace.map((req, idx) => runOne(req, idx, { config, cache }));

  const sum = (f) => results.reduce((a, r) => a + f(r), 0);
  const uncachedInput = sum((r) => r.cacheSplit.uncached);
  const cacheRead = sum((r) => r.cacheSplit.cachedRead);
  const cacheWrite = sum((r) => r.cacheSplit.cacheWrite);
  const totals = {
    requests: results.length,
    managedInputTokens: sum((r) => r.inputTokens),
    baselineInputTokens: sum((r) => r.baselineInput),
    managedCost: round6(sum((r) => r.managedCost)),
    baselineCost: round6(sum((r) => r.baselineCost)),
    escalations: results.filter((r) => r.routing.escalated).length,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    uncachedInputTokens: uncachedInput,
  };
  totals.escalationRate = round6(totals.escalations / totals.requests);
  // token 维度命中率 = 命中读 /（命中读 + 未缓存输入）；写入不计入命中
  totals.tokenHitRate = round6(cacheRead / Math.max(1, cacheRead + uncachedInput));
  totals.costRatio = round6(totals.managedCost / Math.max(1e-12, totals.baselineCost));
  totals.savingsPct = round6((1 - totals.costRatio) * 100);

  // 升档盈亏：实际升档率 vs 盈亏阈值
  const be = breakEvenEscalation(
    [...config.tiers].sort((a, b) => a.rank - b.rank)[0],
    [...config.tiers].sort((a, b) => b.rank - a.rank)[0],
    { inputTokens: Math.round(totals.managedInputTokens / totals.requests), outputTokens: 200 },
  );

  const fingerprint = createHash('sha256')
    .update(JSON.stringify({ config, trace }))
    .digest('hex');
  const resultHash = createHash('sha256').update(JSON.stringify(results)).digest('hex');

  return { fingerprint, resultHash, totals, breakEven: be, results };
}

// 固定知识片段进缓存的规划（复用次数来自重放统计的确定性计数）
export function knowledgePrefixPlan(trace, config) {
  const counts = new Map();
  for (const req of trace) for (const c of req.chunks) counts.set(c.id, (counts.get(c.id) ?? 0) + 1);
  const frags = trace[0]?.chunks ?? [];
  return planPrefix(frags, frags.map((f) => counts.get(f.id) ?? 0), {
    writeSurcharge: config.prefixEconomics?.writeSurcharge ?? 0.25,
    readFactor: config.prefixEconomics?.readFactor ?? 0.1,
  });
}

function round6(x) {
  return Math.round(x * 1e6) / 1e6;
}
