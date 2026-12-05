
// 摘要：句子打分、去重、长度控制、保留首尾
export function splitSentences(text) {
  return String(text ?? '')
    .split(/(?<=[。！？.!?])\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// 打分：位置、长度、关键词三个因子，越靠前越重要
export function score(sentence, index, total, keywords = []) {
  const len = sentence.length;
  const pos = 1 - index / Math.max(1, total);
  const hit = keywords.reduce((a, k) => a + (k && sentence.includes(k) ? 1 : 0), 0);
  const lenScore = len < 10 ? 0.3 : len > 120 ? 0.5 : 1;
  return pos * 1.5 + hit * 1.2 + lenScore;
}

// 抽取：按分数选，但首尾句必须保留——首句通常交代主题、尾句常是结论
export function extract(text, { maxChars = 200, keywords = [] } = {}) {
  const sents = splitSentences(text);
  if (!sents.length) return { summary: '', used: [] };
  const scored = sents.map((s, i) => ({ s, i, sc: score(s, i, sents.length, keywords) }));
  const must = new Set([0, sents.length - 1].filter((i) => i >= 0 && i < sents.length));
  const rest = scored.filter((x) => !must.has(x.i)).sort((a, b) => b.sc - a.sc);
  const chosen = new Set(must);
  let total = [...must].reduce((a, i) => a + sents[i].length, 0);
  for (const x of rest) {
    if (total + x.s.length > maxChars) continue;
    chosen.add(x.i);
    total += x.s.length;
  }
  const used = [...chosen].sort((a, b) => a - b);
  return { summary: used.map((i) => sents[i]).join(''), used };
}

// 重复：两句相似度太高只留一句
export function dedupe(sentences, { threshold = 0.8 } = {}) {
  const out = [];
  for (const s of sentences) {
    const dup = out.some((o) => similarity(o, s) >= threshold);
    if (!dup) out.push(s);
  }
  return out;
}

function similarity(a, b) {
  const A = new Set(a), B = new Set(b);
  let inter = 0;
  for (const c of A) if (B.has(c)) inter++;
  return inter / Math.max(1, Math.min(A.size, B.size));
}
