
// 实体识别：类型、边界、去重、归一
export function extract(tokens, tags, { types = ["PER", "LOC", "ORG"] } = {}) {
  const out = [];
  let cur = null;
  for (let i = 0; i < tokens.length; i++) {
    const t = tags[i] ?? "O";
    if (t === "O") { if (cur) { out.push(cur); cur = null; } continue; }
    const [prefix, type] = t.split("-");
    if (!types.includes(type)) { if (cur) { out.push(cur); cur = null; } continue; }
    if (prefix === "B" || !cur || cur.type !== type) {
      if (cur) out.push(cur);
      cur = { type, text: tokens[i], start: i, end: i + 1 };
    } else {
      cur.text += tokens[i];
      cur.end = i + 1;
    }
  }
  if (cur) out.push(cur);
  return out;
}

// 去重：同一位置同一类型只留一个，重叠的长的优先
export function dedupe(entities) {
  const sorted = [...entities].sort((a, b) => b.text.length - a.text.length);
  const out = [];
  for (const e of sorted) {
    if (out.some((o) => o.start < e.end && e.start < o.end)) continue;
    out.push(e);
  }
  return out.sort((a, b) => a.start - b.start);
}

// 归一：大小写和空白的差异不该算两个实体
export function normalize(text) {
  return String(text ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

// 校验：实体的位置必须落在文本范围内
export function valid(entity, text) {
  return { ok: entity.start >= 0 && entity.end <= text.length && entity.start < entity.end };
}
