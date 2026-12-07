
// 切块：按长度、重叠、边界对齐、序号
export function split(text, size, overlap = 0) {
  const s = String(text);
  const out = [];
  let i = 0;
  while (i < s.length) {
    out.push({ index: out.length, from: i, to: Math.min(s.length, i + size), text: s.slice(i, Math.min(s.length, i + size)) });
    if (i + size >= s.length) break;
    i += size - overlap;
  }
  return out;
}

// 边界：切点尽量落在句号上，落在字中间会切断词
export function align(text, size) {
  const s = String(text);
  const cut = s.lastIndexOf("。", size);
  return { cut: cut > size * 0.5 ? cut + 1 : size };
}

// 序号：块的序号从零开始且连续，去重靠序号加内容摘要
export function id(chunk) {
  let h = 0;
  for (const c of chunk.text) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `${chunk.index}:${h.toString(16).slice(0, 6)}`;
}

// 覆盖：所有块拼起来要等于原文，重叠部分要能对上
export function cover(chunks, text) {
  const sorted = [...chunks].sort((a, b) => a.from - b.from);
  let at = 0;
  for (const c of sorted) {
    if (c.from > at) return { ok: false, gap: c.from - at };
    at = Math.max(at, c.to);
  }
  return { ok: at >= text.length, end: at };
}
