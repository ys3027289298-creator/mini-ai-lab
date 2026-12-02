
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
