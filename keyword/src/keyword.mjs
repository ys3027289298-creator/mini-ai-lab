
// 关键词：词频、停用词、短语合并、去重
export function tokens(text) {
  return String(text ?? "").toLowerCase()
    .replace(/[^\w\u4e00-\u9fa5]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

// 单个英文字母是噪声，单个汉字却可能是一个词：催、退、卡
function meaningful(t) {
  return t.length >= 2 || /^[\u4e00-\u9fa5]$/.test(t);
}

export function rank(text, { stopwords = [], top = 10 } = {}) {
  const stop = new Set(stopwords);
  const freq = new Map();
  for (const t of tokens(text)) {
    if (stop.has(t) || !meaningful(t)) continue;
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

// 语料统计：词频 tf、文档频率 df、比值 tf/df
// 口语填充词在同一篇里反复出现、出现的文档却不多，比值会把它们顶上来
export function corpusStats(docs) {
  const tf = new Map();
  const df = new Map();
  for (const doc of docs ?? []) {
    const ts = Array.isArray(doc) ? doc.map(String) : tokens(doc);
    const seen = new Set();
    for (const t of ts) {
      if (!meaningful(t)) continue;
      tf.set(t, (tf.get(t) ?? 0) + 1);
      if (!seen.has(t)) {
        seen.add(t);
        df.set(t, (df.get(t) ?? 0) + 1);
      }
    }
  }
  return [...tf.entries()]
    .map(([word, freq]) => {
      const docsWith = df.get(word) ?? 0;
      return { word, tf: freq, df: docsWith, ratio: docsWith ? freq / docsWith : 0 };
    })
    .sort((a, b) => b.ratio - a.ratio || a.word.localeCompare(b.word));
}

// 阈值由语料规模定出：语料越小，单篇里重复几次越说明不了什么，阈值要高
// 规模上来之后比值趋于稳定，阈值可以降；区间上界不含本身
const RATIO_THRESHOLDS = [
  { under: 10, ratio: 3 },
  { under: 100, ratio: 2.5 },
  { under: 1000, ratio: 2 },
  { under: Infinity, ratio: 1.5 },
];

export function thresholdFor(docCount) {
  const n = Number(docCount);
  if (!Number.isFinite(n) || n <= 0) return Infinity;
  const row = RATIO_THRESHOLDS.find((r) => n < r.under) ?? RATIO_THRESHOLDS[RATIO_THRESHOLDS.length - 1];
  return row.ratio;
}

// 自动停用词：比值超过阈值就进表，不用再等人工半年一更
// 阈值按领域分开算；没配的领域只能退回全局表，退回时放宽——宁可留一个废词，也别漏掉真问题
export function deriveStopwords(docs, { domain = 'global', thresholds = {}, relax = 1.5 } = {}) {
  const stats = corpusStats(docs);
  const own = thresholds?.[domain];
  const calibrated = Number.isFinite(own) && own > 0;
  const global = thresholds?.global;
  // 全局那份只作兜底：有全局阈值就用它，没有就按语料规模估，再乘放宽系数
  const base = Number.isFinite(global) && global > 0 ? global : thresholdFor(Array.isArray(docs) ? docs.length : 0);
  const threshold = calibrated ? own : base * relax;
  const stopwords = stats.filter((s) => s.ratio > threshold).map((s) => s.word);
  return { domain, threshold, fallback: !calibrated, stopwords };
}

// 抽查：抽出来的词全落在停用词表里，说明这一条一个能用的词都没有
// 这种错不用看指标，拿一条真实结果看一眼就能发现
export function audit(extracted, stopwords) {
  const list = (extracted ?? [])
    .map((x) => (typeof x === 'string' ? x : x?.word))
    .filter(Boolean);
  if (!list.length) return { ok: false, reason: 'empty', total: 0, stopwordCount: 0, usable: [] };
  const stop = new Set(stopwords ?? []);
  const usable = list.filter((w) => !stop.has(w));
  return {
    ok: usable.length > 0,
    reason: usable.length ? undefined : 'all_stopwords',
    total: list.length,
    stopwordCount: list.length - usable.length,
    usable,
  };
}
