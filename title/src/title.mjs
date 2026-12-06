
// 标题生成：长度约束、去重、序号规则、空标题兜底
export function clamp(title, { max = 30 } = {}) {
  const s = String(title ?? "").trim().replace(/\s+/g, " ");
  if (s.length <= max) return { text: s, truncated: false };
  // 截断要在词边界上，不能把一个词切成两半
  const cut = s.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return { text: (sp > max * 0.6 ? cut.slice(0, sp) : cut) + "…", truncated: true };
}

// 去重：同名标题要加序号，序号从二开始
export function unique(title, existing) {
  if (!existing.includes(title)) return title;
  let n = 2;
  while (existing.includes(`${title} (${n})`)) n++;
  return `${title} (${n})`;
}

// 兜底：正文为空或太短时不能给空标题
export function fallback(body) {
  const s = String(body ?? "").trim();
  if (!s) return "无标题";
  return clamp(s.split(/[。！？.!?]/)[0] || s).text || "无标题";
}

// 结构化：给标题附一份来源，便于回溯是哪段生成的
export function withSource(title, source) {
  return { title, source: String(source ?? "").slice(0, 80) };
}
