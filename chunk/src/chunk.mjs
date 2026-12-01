
// 文档切分：定长重叠、按段落、按语义边界
export function fixedChunks(text, { size = 100, overlap = 20 } = {}) {
  if (size <= 0 || overlap < 0 || overlap >= size) return [];
  const out = [];
  let i = 0;
  while (i < text.length) {
    out.push({ start: i, end: Math.min(text.length, i + size), text: text.slice(i, i + size) });
    if (i + size >= text.length) break;
    i += size - overlap;
  }
  return out;
}

// 按段落切，段落超长再按句子切
export function paragraphChunks(text, { maxLen = 200 } = {}) {
  const paras = text.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
  const out = [];
  let buf = '';
  const flush = () => { if (buf) { out.push(buf); buf = ''; } };
  for (const p of paras) {
    if (p.length > maxLen) {
      flush();
      for (const s of p.split(/(?<=[。！？.!?])\s*/).filter(Boolean)) {
        if (s.length > maxLen) {
          for (const c of fixedChunks(s, { size: maxLen, overlap: 0 })) out.push(c.text);
        } else if ((buf + s).length > maxLen) { flush(); buf = s; }
        else buf += s;
      }
      flush();
    } else if ((buf + '\n\n' + p).length > maxLen) { flush(); buf = p; }
    else buf = buf ? buf + '\n\n' + p : p;
  }
  flush();
  return out;
}

// 切分质量：覆盖完整且不重叠过多
export function coverage(text, chunks, { size }) {
  if (!text.length) return { covered: 1, duplicateRatio: 0 };
  const seen = new Uint8Array(text.length);
  for (const c of chunks) for (let i = c.start; i < c.end; i++) seen[i] = 1;
  let covered = 0;
  for (const v of seen) covered += v;
  const totalSpan = chunks.reduce((a, c) => a + (c.end - c.start), 0);
  return {
    covered: covered / text.length,
    duplicateRatio: totalSpan ? (totalSpan - covered) / totalSpan : 0,
  };
}
