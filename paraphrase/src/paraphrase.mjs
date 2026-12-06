
// 改写：相似度约束、长度控制、关键实体保留
export function jaccard(a, b) {
  const sa = new Set(String(a ?? "").split(/\s+/).filter(Boolean));
  const sb = new Set(String(b ?? "").split(/\s+/).filter(Boolean));
  if (!sa.size && !sb.size) return 1;
  let inter = 0;
  for (const x of sa) if (sb.has(x)) inter++;
  return inter / (sa.size + sb.size - inter);
}

// 可接受：改了但没改太多，太低是同义重复，太高是没改动
export function acceptable(original, rewritten, { min = 0.2, max = 0.8 } = {}) {
  const s = jaccard(original, rewritten);
  if (s < min) return { ok: false, reason: "too_different", score: s };
  if (s > max) return { ok: false, reason: "too_similar", score: s };
  return { ok: true, score: s };
}

// 实体保留：数字、专有名词不能被改掉
export function keepEntities(original, rewritten) {
  const ents = String(original ?? "").match(/\d+(\.\d+)?/g) ?? [];
  const missing = ents.filter((e) => !String(rewritten).includes(e));
  return { ok: missing.length === 0, missing };
}

// 长度：改写后不能膨胀太多，膨胀意味着加了原文没有的内容
export function lengthOk(original, rewritten, { maxRatio = 1.5 } = {}) {
  const a = String(original ?? "").length;
  const b = String(rewritten ?? "").length;
  if (a === 0) return { ok: b === 0 };
  return { ok: b / a <= maxRatio, ratio: b / a };
}
