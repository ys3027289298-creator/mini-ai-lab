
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
