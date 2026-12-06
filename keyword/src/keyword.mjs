
// 关键词：词频、停用词、短语合并、去重
export function tokens(text) {
  return String(text ?? "").toLowerCase()
    .replace(/[^\w\u4e00-\u9fa5]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

export function rank(text, { stopwords = [], top = 10 } = {}) {
  const stop = new Set(stopwords);
  const freq = new Map();
  for (const t of tokens(text)) {
    if (stop.has(t) || t.length < 2) continue;
    freq.set(t, (freq.get(t) ?? 0) + 1);
  }
  return [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, top)
    .map(([word, count]) => ({ word, count }));
}

// 短语：相邻高频词要合成一个，否则关键词被切成碎片
export function phrases(text, { window = 2 } = {}) {
  const ts = tokens(text);
  const m = new Map();
  for (let i = 0; i + window <= ts.length; i++) {
    const p = ts.slice(i, i + window).join(" ");
    m.set(p, (m.get(p) ?? 0) + 1);
  }
  return [...m.entries()].filter(([, c]) => c > 1).sort((a, b) => b[1] - a[1])
    .map(([phrase, count]) => ({ phrase, count }));
}

// 去重：一个短语包含另一个时只留长的，短的是碎片
export function dropSubsumed(list) {
  return list.filter((a) => !list.some((b) => b !== a && b.word.includes(a.word) && b.word.length > a.word.length));
}
