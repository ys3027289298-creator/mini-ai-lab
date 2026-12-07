
// 语音识别：分段、时间戳、置信度、合并
export function segment(text, maxLen) {
  const out = [];
  let cur = "";
  for (const ch of String(text ?? "")) {
    cur += ch;
    if (cur.length >= maxLen && /[。！？.!?]/.test(ch)) { out.push(cur); cur = ""; }
    else if (cur.length >= maxLen * 1.5) { out.push(cur); cur = ""; }
  }
  if (cur) out.push(cur);
  return out;
}

// 时间戳：每段要带起止时间，否则无法定位
export function stamp(segments, durationMs) {
  const total = segments.reduce((a, s) => a + s.length, 0) || 1;
  let acc = 0;
  return segments.map((s) => {
    const start = Math.round(acc / total * durationMs);
    acc += s.length;
    return { text: s, start, end: Math.round(acc / total * durationMs) };
  });
}

// 置信度：低于阈值的段要标记，交给人工复核
export function lowConfidence(items, { threshold = 0.6 } = {}) {
  return items.filter((i) => (i.confidence ?? 1) < threshold).map((i) => i.text);
}

// 合并：相邻段之间没有标点的要补一个，否则读起来粘连
export function join(segments) {
  return segments.reduce((acc, s) => acc + (/[。！？.!?]$/.test(acc) || !acc ? "" : "，") + s, "");
}
