
// 延迟预算：首字延迟、总时长、流式拆解、超时策略
export function budget({ ttftMs, tokensPerSec, maxTokens }) {
  if (ttftMs < 0 || tokensPerSec <= 0 || maxTokens < 0) return null;
  const genMs = (maxTokens / tokensPerSec) * 1000;
  return { ttftMs, genMs: Math.round(genMs), totalMs: Math.round(ttftMs + genMs) };
}

// 拆解：总延迟 = 排队 + 首字 + 生成，哪段最长就该优化哪段
export function breakdown({ queueMs = 0, ttftMs = 0, genMs = 0 }) {
  const total = queueMs + ttftMs + genMs;
  const parts = [
    { name: 'queue', ms: queueMs },
    { name: 'ttft', ms: ttftMs },
    { name: 'generate', ms: genMs },
  ].sort((a, b) => b.ms - a.ms);
  return { total, dominant: parts[0].name, share: total ? parts[0].ms / total : 0 };
}

// 超时：超过预算就中断，但流式响应已经吐出的部分要保留
export function shouldAbort(elapsedMs, budgetMs, { hard = 1.2 } = {}) {
  if (elapsedMs <= budgetMs) return { abort: false };
  return { abort: true, hard: elapsedMs > budgetMs * hard, over: elapsedMs - budgetMs };
}

// 首字延迟的达标率：P95 以内算达标，平均值会被少数极慢请求拉高
export function withinSLO(samples, sloMs) {
  if (!samples?.length) return { rate: 0, ok: false };
  const ok = samples.filter((s) => s <= sloMs).length;
  return { rate: ok / samples.length, ok: ok / samples.length >= 0.95 };
}
