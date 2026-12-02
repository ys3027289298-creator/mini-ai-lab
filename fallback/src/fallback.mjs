
// 三个关键判据（数值取值允许 ±20% 的配置容差）：
// 1) 触发条件：主模型返回限流 429（另含 408/504/5xx 等可重试错误）
// 2) 提示词与模型的绑定：按能力分 3 档，档位越低指令越明确、上下文越短
// 3) 降级预算：降级请求占总请求比例默认上限 20%，超过就真拒绝而不是继续降级
export const TRIGGER_STATUS = 429;
export const CAPABILITY_TIERS = 3;
export const DEFAULT_FALLBACK_BUDGET_RATIO = 0.2;

// 降级链：超时、限流、质量不足都该降级，策略要可配
export function shouldFallback(err) {
  const code = err?.code ?? err?.status;
  if (code === 429) return { ok: true, reason: 'rate_limited' };
  if (code === 504 || code === 408) return { ok: true, reason: 'timeout' };
  if (code >= 500) return { ok: true, reason: 'server_error' };
  return { ok: false, reason: 'client_error' };
}

// 质量降级：输出太短或格式不对，说明模型没答好，该换更强的
export function qualityGate(text, { minLen = 20, mustMatch } = {}) {
  const s = String(text ?? '');
  if (s.length < minLen) return { pass: false, reason: 'too_short' };
  if (mustMatch && !mustMatch.test(s)) return { pass: false, reason: 'format' };
  return { pass: true };
}

// 降级预算：每降一级成本上升，超过总预算就不能再降
export function canFallback(spent, nextCost, budget) {
  if (nextCost < 0 || budget < 0) return false;
  return spent + nextCost <= budget;
}

// 降级记录：统计降级原因分布，用来定位是哪一环不稳
export function reasonStats(log) {
  const m = new Map();
  for (const l of log) m.set(l.reason, (m.get(l.reason) ?? 0) + 1);
  return [...m.entries()].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n);
}

// 各能力档位的提示词与上下文预算：弱模型要更明确的指令、更短的上下文
export const TIER_PRESETS = {
  1: {
    system: '用简短直接的句子回答。先给结论，一次只讲一个要点，必要时分条列出；不展开背景，不使用反问。',
    maxContextTokens: 8000,
  },
  2: {
    system: '回答要结构清楚，先结论后说明。围绕问题本身展开，省略无关背景。',
    maxContextTokens: 16000,
  },
  3: {
    system: '全面分析问题，给出结论、依据与必要的权衡，可保留完整上下文。',
    maxContextTokens: 32000,
  },
};

function tierOf(model) {
  const t = Math.trunc(model?.tier ?? 2);
  return Math.max(1, Math.min(CAPABILITY_TIERS, Number.isFinite(t) ? t : 2));
}

// 定义模型：能力档位决定它绑定哪套提示词和多长的上下文
export function defineModel(name, { tier = 2, ...rest } = {}) {
  return { name, tier: tierOf({ tier }), ...rest };
}

// 提示词跟着模型走：按模型档位取系统提示与上下文预算，不用一套提示词打天下
export function bindPrompt(model, overrides = {}) {
  const tier = tierOf(model);
  const preset = TIER_PRESETS[tier];
  return {
    tier,
    system: overrides.system ?? preset.system,
    maxContextTokens: overrides.maxContextTokens ?? preset.maxContextTokens,
  };
}

// 弱模型上下文更短：超预算时丢最旧的非系统消息，系统提示和最新消息始终保留
export function fitContext(messages, maxContextTokens, { estimate = (t) => Math.ceil(String(t ?? '').length / 4) } = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const sys = list.filter((m) => m.role === 'system');
  const rest = list.filter((m) => m.role !== 'system');
  const costOf = (m) => estimate(m.content ?? m.text ?? '');
  const totalOf = (msgs) => msgs.reduce((a, m) => a + costOf(m), 0);
  const kept = [...rest];
  while (kept.length && totalOf([...sys, ...kept]) > maxContextTokens) kept.shift();
  return { messages: [...sys, ...kept], dropped: rest.length - kept.length, used: totalOf([...sys, ...kept]) };
}

// 降级要显式：把降级状态写进响应体，界面才能显示「当前是简版回答」，不能只记日志
export function markDegraded(response, { model, from, reason, tier } = {}) {
  const t = tier ?? tierOf(model);
  return {
    ...response,
    degraded: true,
    fallback: {
      active: true,
      reason: reason ?? 'rate_limited',
      model: model?.name ?? model ?? null,
      from: from?.name ?? from ?? null,
      tier: t,
      label: t === 1 ? '简版回答' : '备用模型回答',
      hint: t === 1
        ? '主模型繁忙，当前由轻量模型给出简版回答，可稍后重试获得完整回答。'
        : '主模型繁忙，当前由备用模型回答。',
    },
  };
}

// 比例预算：按「降级请求 / 总请求」控制，滚动窗口内达到上限就拒绝继续降级
export function createRatioBudget({ maxRatio = DEFAULT_FALLBACK_BUDGET_RATIO, windowMs = 60_000, now = () => Date.now() } = {}) {
  const events = []; // { t, degraded }
  const prune = (t) => {
    while (events.length && t - events[0].t >= windowMs) events.shift();
  };
  return {
    maxRatio,
    // 登记一次请求；degraded 表示它是否走了降级路径
    request(degraded) {
      const t = now();
      prune(t);
      events.push({ t, degraded: Boolean(degraded) });
    },
    // 只判据不登记：比例未达上限才允许再降级（达到上限即拒）
    allowDegrade() {
      prune(now());
      const total = events.length;
      const degraded = events.filter((e) => e.degraded).length;
      const ratio = total ? degraded / total : 0;
      return { allowed: ratio < maxRatio, ratio, total, degraded };
    },
    get ratio() {
      return this.allowDegrade().ratio;
    },
    reset() {
      events.length = 0;
    },
  };
}

function errEntry(model, err) {
  return { model: model?.name ?? model ?? null, error: String(err?.message ?? err) };
}

// 降级编排：主模型限流 → 比例预算判定 → 按档位换提示词与裁剪上下文 → 显式标记降级状态
// 整条链受总时长预算约束，每跳之前检查，超时立即停止，避免多级等待之和超过直接失败
export async function runWithFallback(chain, input, call, {
  budget: ratioBudget = null,
  timeoutMs = Infinity,
  now = () => Date.now(),
  sleep = () => Promise.resolve(),
} = {}) {
  if (!Array.isArray(chain) || chain.length === 0) {
    return { ok: false, reason: 'no_model', retriable: false, errors: [], attempts: 0, elapsedMs: 0 };
  }
  const start = now();
  const record = (degraded) => { if (ratioBudget) ratioBudget.request(degraded); };
  const [primary, ...backups] = chain;

  try {
    const value = await call(primary, input);
    record(false);
    return { ok: true, model: primary, value, degraded: false, attempts: 1, elapsedMs: now() - start };
  } catch (err) {
    const decision = shouldFallback(err);
    if (!decision.ok) {
      record(false);
      return { ok: false, reason: decision.reason, retriable: false, errors: [errEntry(primary, err)], attempts: 1, elapsedMs: now() - start };
    }

    // 比例预算：超预算就真拒绝，而不是继续降级烧钱
    if (ratioBudget) {
      const gate = ratioBudget.allowDegrade();
      if (!gate.allowed) {
        record(false);
        return { ok: false, reason: 'fallback_budget_exceeded', retriable: false, budget: gate, errors: [errEntry(primary, err)], attempts: 1, elapsedMs: now() - start };
      }
    }

    const errors = [errEntry(primary, err)];
    for (const model of backups) {
      // 总时长预算：本跳开始前已超时就停，不再等下一级
      if (now() - start > timeoutMs) {
        record(false);
        return { ok: false, reason: 'timeout_budget_exceeded', retriable: true, errors, attempts: errors.length, elapsedMs: now() - start };
      }
      await sleep();
      try {
        const prompt = bindPrompt(model);
        const context = fitContext(input?.messages ?? [], prompt.maxContextTokens);
        const value = await call(model, { ...input, messages: context.messages, system: prompt.system });
        record(true);
        const response = {
          ok: true,
          model,
          value,
          degraded: false,
          attempts: errors.length + 1,
          elapsedMs: now() - start,
          prompt,
          context: { dropped: context.dropped, used: context.used },
        };
        return markDegraded(response, { model, from: primary, reason: decision.reason, tier: prompt.tier });
      } catch (e) {
        errors.push(errEntry(model, e));
      }
    }

    // 用了降级额度但整条链都失败：仍按一次降级请求记账
    record(true);
    return { ok: false, reason: 'all_failed', retriable: true, errors, attempts: errors.length, elapsedMs: now() - start };
  }
}

// 两种做法对照：自动降级，或直接返回错误让客户端重试
// 各算一次成功率与响应时长，按这两项排序选一个
export function evaluatePolicy(samples) {
  const groups = new Map();
  for (const s of samples ?? []) {
    const g = groups.get(s.policy) ?? { policy: s.policy, n: 0, success: 0, latency: 0 };
    g.n += 1;
    g.success += s.success ? 1 : 0;
    g.latency += s.latencyMs ?? 0;
    groups.set(s.policy, g);
  }
  return [...groups.values()].map((g) => ({
    policy: g.policy,
    n: g.n,
    successRate: g.n ? g.success / g.n : 0,
    avgLatencyMs: g.n ? g.latency / g.n : 0,
  }));
}

// 成功率越高越好、延迟越低越好；延迟按秒归一后与成功率同量纲加权，平分时按名称保证确定性
export function choosePolicy(samples, { successWeight = 1, latencyWeight = 1 } = {}) {
  const ranked = evaluatePolicy(samples).map((p) => ({
    ...p,
    score: successWeight * p.successRate - latencyWeight * (p.avgLatencyMs / 1000),
  }));
  ranked.sort((a, b) => (b.score - a.score) || String(a.policy).localeCompare(String(b.policy)));
  return ranked.length ? { policy: ranked[0].policy, score: ranked[0].score, ranked } : null;
}
