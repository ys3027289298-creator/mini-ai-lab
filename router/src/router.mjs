
// 模型路由：按难度分发、成本控制、降级、路由统计
export function pickModel(query, models, { budgetPerCall } = {}) {
  const complexity = scoreComplexity(query);
  const candidates = models
    .filter((m) => budgetPerCall === undefined || m.cost <= budgetPerCall)
    .filter((m) => m.maxComplexity >= complexity)
    .sort((a, b) => a.cost - b.cost);
  return candidates[0] ?? null;
}

// 复杂度：长度、问号、代码块、多步指令都是信号
export function scoreComplexity(query) {
  const s = String(query ?? '');
  let score = 0;
  if (s.length > 200) score += 2;
  else if (s.length > 80) score += 1;
  if (/```/.test(s)) score += 2;
  const steps = (s.match(/[1-9][\.、)]/g) ?? []).length;
  if (steps >= 3) score += 2;
  else if (steps >= 1) score += 1;
  if (/(分析|推理|比较|评估)/.test(s)) score += 1;
  return score;
}

// 语义信号：难问题往往很短（「为什么……」十几个字），长度看不出来，要看推理意图
const REASON_PATTERNS = [
  /为什么|为何|原因|凭什么/,
  /怎么(办|做|理解|解释)|如何(理解|解释|证明|推导)/,
  /证明|推导|论证|解释一下/,
  /如果.*会|假设|假如/,
  /区别|对比|权衡|取舍/,
  /分析|推理|评估|判断/,
];
export function hasReasoningSignal(query) {
  const s = String(query ?? '');
  return REASON_PATTERNS.some((re) => re.test(s));
}

// 置信度路由：小模型先给答案和置信度，低于阈值就升级大模型
// 置信度要先校准——模型普遍偏低会导致大部分请求都升级，成本回到解放前
export function confidenceRoute(confidence, { threshold = 0.5, calibrated = true, calibration = { slope: 1, bias: 0 } } = {}) {
  let c = Number(confidence);
  if (!Number.isFinite(c)) return { model: 'big', escalate: true, reason: 'invalid_confidence', confidence: c };
  c = clamp01(c);
  const score = calibrated ? clamp01(calibration.slope * c + calibration.bias) : c;
  if (score < threshold) return { model: 'big', escalate: true, reason: 'below_threshold', confidence: score };
  return { model: 'small', escalate: false, reason: 'confident', confidence: score };
}

// 综合路由：短问题若带推理意图，直接升级，不等置信度
export function routeRequest(query, confidence, opts = {}) {
  if (hasReasoningSignal(query)) return { model: 'big', escalate: true, reason: 'reasoning_signal', confidence: clamp01(Number(confidence) || 0) };
  return confidenceRoute(confidence, opts);
}

function clamp01(x) {
  return Math.max(0, Math.min(1, x));
}

// 升级率：置信度低于阈值的请求数 / 总请求数
export function escalationRate(samples, threshold) {
  const n = samples?.length ?? 0;
  if (!n) return 0;
  let escalated = 0;
  for (const c of samples) if (Number(c) < threshold) escalated++;
  return escalated / n;
}

// 阈值校准（目标升级率反推阈值）：取置信度分布的最近秩分位数，保证重放稳定
// target=0.2 表示希望两成请求升级，返回的阈值使恰好约两成样本低于它
export function calibrateThreshold(samples, targetRate) {
  const arr = (samples ?? []).filter((x) => Number.isFinite(Number(x))).map(Number).sort((a, b) => a - b);
  if (!arr.length) return 0.5;
  const t = clamp01(targetRate ?? 0);
  if (t === 0) return arr[0];
  if (t === 1) return arr[arr.length - 1] + 1e-9;
  // 最近秩：低于阈值的样本数 k=round(rate*n)；判定用严格小于，阈值取第 k 小与下一个值的中点
  const k = Math.min(arr.length - 1, Math.max(1, Math.round(t * arr.length)));
  return (arr[k - 1] + arr[k]) / 2;
}

// 按两类错误的相对代价定阈值：答错的代价越高，阈值越松（越低，越容易升级）
// 漏升级（小模型答错）代价 missCost；误升级（本可答对却用了大模型）代价 falseAlarmCost
export function thresholdByCost(missCost, falseAlarmCost) {
  if (!(missCost >= 0) || !(falseAlarmCost >= 0) || missCost + falseAlarmCost === 0) return 0.5;
  // 贝叶斯边界：升级的期望代价开始低于不升级时就升级
  return clamp01(falseAlarmCost / (missCost + falseAlarmCost));
}

// 业务容忍度映射：涉及事实的保守（阈值松、易升级），闲聊激进（阈值紧、省钱）
export function thresholdByDomain(domain, { factual = 0.3, casual = 0.8, default: d = 0.5 } = {}) {
  if (domain === 'factual') return factual;
  if (domain === 'casual') return casual;
  return d;
}

// 升级带来的花费口径（题面口径）：升级率 × 大小模型单价差
export function escalationCost(samples, threshold, { smallCost, bigCost }) {
  return escalationRate(samples, threshold) * (bigCost - smallCost);
}

// 相对「全走大模型」每请求实际省下的钱：没升级的部分才省，升级部分两边都付大模型价
export function savingsVsAllBig(samples, threshold, { smallCost, bigCost }) {
  return (1 - escalationRate(samples, threshold)) * (bigCost - smallCost);
}

// 期望单位成本：把答错代价也算进来，找成本-质量平衡点用这个
export function expectedCost(samples, threshold, { smallCost, bigCost, missCost, smallErrorRate }) {
  const r = escalationRate(samples, threshold);
  return smallCost + r * (bigCost - smallCost) + (1 - r) * smallErrorRate * missCost;
}

// 在候选阈值里挑期望成本最低的；同成本取升级率低的（更省）
export function tuneThreshold(samples, thresholds, costs) {
  let best = null;
  for (const t of thresholds) {
    const cand = {
      threshold: t,
      rate: escalationRate(samples, t),
      expected: expectedCost(samples, t, costs),
    };
    if (!best || cand.expected < best.expected || (cand.expected === best.expected && cand.rate < best.rate)) best = cand;
  }
  return best;
}

// 反例守卫：只按成本选模型时，难问题在小模型上反复重试，总成本可能超过直接用大模型
export function retryGuard({ smallCost, bigCost, retries }) {
  const n = Number(retries);
  if (!(n >= 0)) return { ok: false, reason: 'bad_retries', retryCost: 0, bigCost };
  const retryCost = smallCost * n;
  return { ok: retryCost <= bigCost, reason: retryCost > bigCost ? 'retries_beat_big_model' : 'within_budget', retryCost, bigCost };
}

// 两种复杂度判断方式对照：按输入特征预估（一次判断、预估不准）vs 小模型先答看置信度（多一次调用、更准）
// 各算一次判断成本与准确率，按「单位准确率成本」排序选一个；同成本取准确率高的
export function compareStrategies(strategies) {
  const ranked = (strategies ?? [])
    .filter((s) => Number.isFinite(s?.judgeCost) && Number.isFinite(s?.accuracy) && s.accuracy > 0)
    .map((s) => ({ ...s, costPerAccuracy: s.judgeCost / s.accuracy }))
    .sort((a, b) => a.costPerAccuracy - b.costPerAccuracy || b.accuracy - a.accuracy);
  return { best: ranked[0] ?? null, ranking: ranked };
}

// 确定性校验：同一批请求重放两次，路由结果必须一致（阈值校准用分位数、不依赖时间或随机量）
export function replayConsistent(requests, routeFn) {
  const first = requests.map((r) => routeFn(r));
  const second = requests.map((r) => routeFn(r));
  for (let i = 0; i < first.length; i++) {
    if (JSON.stringify(first[i]) !== JSON.stringify(second[i])) {
      return { consistent: false, index: i, first: first[i], second: second[i] };
    }
  }
  return { consistent: true, n: requests.length };
}

// 降级：主模型失败切备用，切换要记录原因
export function withFallback(chain, call) {
  return async (input) => {
    const errors = [];
    for (const m of chain) {
      try { return { ok: true, model: m, value: await call(m, input) }; }
      catch (e) { errors.push({ model: m, error: e.message }); }
    }
    return { ok: false, errors };
  };
}

// 统计：各模型被选中的次数与平均成本，用来调路由策略
export function summarize(records) {
  const m = new Map();
  for (const r of records) {
    const cur = m.get(r.model) ?? { model: r.model, n: 0, cost: 0 };
    cur.n++;
    cur.cost += r.cost ?? 0;
    m.set(r.model, cur);
  }
  return [...m.values()].map((x) => ({ ...x, avgCost: x.n ? x.cost / x.n : 0 })).sort((a, b) => b.n - a.n);
}
