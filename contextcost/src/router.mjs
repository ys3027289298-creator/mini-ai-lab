//
// 分级路由与升档：复杂度评分、档位选择、质量门、升档盈亏判据
//

// 复杂度信号（确定性、无模型调用）：长度、多步指令、代码、分析类动词、需要的历史深度
export function scoreComplexity(query, { historyDepth = 0 } = {}) {
  const s = String(query ?? '');
  let score = 0;
  if (s.length > 400) score += 3;
  else if (s.length > 200) score += 2;
  else if (s.length > 80) score += 1;
  if (/```|def |class |function |=>/.test(s)) score += 2;
  const steps = (s.match(/[1-9][\.、)]/g) ?? []).length;
  if (steps >= 3) score += 2;
  else if (steps >= 1) score += 1;
  if (/(分析|推理|比较|评估|权衡|取舍|为什么)/.test(s)) score += 2;
  if (/(那个|这个|刚才|上面|之前)/.test(s)) score += 1; // 指代消解需要更多上下文能力
  score += Math.min(2, Math.floor(historyDepth / 4));
  return score;
}

// 按复杂度选最便宜的够用档位：tier 必须声明 maxComplexity
export function route(query, tiers, { historyDepth = 0 } = {}) {
  const c = scoreComplexity(query, { historyDepth });
  const eligible = tiers
    .filter((t) => t.maxComplexity >= c)
    .sort((a, b) => a.inputPrice - b.inputPrice || a.name.localeCompare(b.name));
  return { complexity: c, tier: eligible[0] ?? null };
}

// 质量门：只用可程序化的硬信号，保证离线可重放（线上可再叠加模型评审）
export function qualityGate(answer, { minLen = 20, mustMatch = null, forbid = null } = {}) {
  const s = String(answer ?? '');
  if (s.trim().length < minLen) return { pass: false, reason: 'too_short' };
  if (mustMatch && !mustMatch.test(s)) return { pass: false, reason: 'format' };
  if (forbid && forbid.test(s)) return { pass: false, reason: 'forbidden' };
  return { pass: true };
}

// 单次调用的档位成本（输入按实际 token，输出按上限预留的保守口径）
export function tierCost(tier, { inputTokens, outputTokens }) {
  const inP = tier.inputPrice ?? 0, outP = tier.outputPrice ?? 0;
  return inputTokens * inP + outputTokens * outP;
}

// 升档盈亏判据：
// 直接高档成本 C_hi = in*phi_i + out*phi_o
// 先低档、以概率 e 升档的期望成本 = C_lo + e*C_hi
// 路由更便宜的条件：e < 1 - C_lo/C_hi = e*
export function breakEvenEscalation(loTier, hiTier, tokens) {
  const cLo = tierCost(loTier, tokens);
  const cHi = tierCost(hiTier, tokens);
  if (cHi <= 0) return { cLo, cHi, threshold: 0, cheaper: false };
  const threshold = 1 - cLo / cHi;
  return { cLo, cHi, threshold, cheaper: true };
}

// 一次「低档 + 条件升档」的实际成本（带预算保护，避免无限升）
export function callWithEscalation({ query, historyDepth, tiers, answer, outputTokens, inputTokens, gate }) {
  const { complexity, tier: first } = route(query, tiers, { historyDepth });
  if (!first) return { ok: false, reason: 'no_eligible_tier', cost: 0 };

  const gateResult = qualityGate(answer, gate);
  const trace = [{ tier: first.name, role: 'first', gate: gateResult }];
  let finalTier = first;

  if (!gateResult.pass) {
    const higher = tiers
      .filter((t) => t.rank > first.rank)
      .sort((a, b) => a.rank - b.rank)[0];
    if (!higher) return { ok: false, reason: 'gate_failed_no_higher_tier', complexity, trace, cost: tierCost(first, { inputTokens, outputTokens }) };
    trace.push({ tier: higher.name, role: 'escalation', reason: gateResult.reason });
    finalTier = higher;
  }

  const cost = tierCost(finalTier, { inputTokens, outputTokens }) +
    (finalTier !== first ? tierCost(first, { inputTokens, outputTokens }) : 0);
  return {
    ok: true,
    complexity,
    escalated: finalTier !== first,
    finalTier: finalTier.name,
    cost,
    trace,
  };
}
