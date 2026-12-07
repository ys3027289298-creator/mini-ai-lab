
// 事实核验：断言抽取、来源比对、判定、存疑
export function claims(text) {
  return String(text ?? "").split(/(?<=[。！？.!?])/).map((s) => s.trim()).filter(Boolean);
}

// 比对：断言里的数字要和来源一致，数字是最容易被编造的部分
export function numbers(claim) {
  return (String(claim ?? "").match(/\d+(\.\d+)?/g) ?? []).map(Number);
}

export function consistent(claim, source) {
  const a = numbers(claim);
  const b = new Set(numbers(source));
  const missing = a.filter((n) => !b.has(n));
  return { ok: missing.length === 0, missing };
}

// 判定：没有来源支持的断言不能算通过，只能标存疑
export function verdict(claim, sources) {
  if (!sources?.length) return { verdict: "unsupported", claim };
  const okCount = sources.filter((s) => consistent(claim, s).ok).length;
  if (okCount === sources.length) return { verdict: "supported", claim };
  if (okCount > 0) return { verdict: "partial", claim, ok: okCount, total: sources.length };
  return { verdict: "contradicted", claim };
}

// 汇总：全部通过才算整体通过，有一条矛盾就整体不通过
export function summarize(results) {
  if (results.some((r) => r.verdict === "contradicted")) return "fail";
  if (results.some((r) => r.verdict !== "supported")) return "review";
  return "pass";
}
