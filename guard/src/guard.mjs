
// 输出护栏：规则、命中、改写、拒绝
export function check(text, rules) {
  const hits = [];
  for (const r of rules) {
    const m = String(text).match(r.pattern);
    if (m) hits.push({ id: r.id, at: m.index, text: m[0], action: r.action ?? "block" });
  }
  return { hits, ok: hits.every((h) => h.action !== "block") };
}

// 改写：把命中的片段替换掉，替换只替换命中的那一段
export function redact(text, hits) {
  let out = String(text);
  const sorted = [...hits].sort((a, b) => b.at - a.at);
  for (const h of sorted) out = out.slice(0, h.at) + "*".repeat(h.text.length) + out.slice(h.at + h.text.length);
  return out;
}

// 顺序：块和改写两类规则要分先后，先判块再改写，否则改写之后块判不出来
export function order(rules) {
  const rank = { block: 0, redact: 1 };
  return [...rules].sort((a, b) => (rank[a.action ?? "block"] ?? 9) - (rank[b.action ?? "block"] ?? 9));
}

// 计数：命中率等于命中批次除以总批次，这个量超过阈值要报警
export function rate(batches, hits) {
  if (!batches) return { rate: 0 };
  return { rate: Math.round((hits / batches) * 1000) / 1000 };
}
