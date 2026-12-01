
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

// ---------- 语义边界 ----------

// 句子切分：保留原文偏移，结果只由文本决定
export function splitSentences(text) {
  const src = String(text ?? '');
  if (!src) return [];
  const out = [];
  const push = (a, b) => {
    const raw = src.slice(a, b);
    const lead = raw.length - raw.trimStart().length;
    const body = raw.trim();
    if (body) out.push({ start: a + lead, end: a + lead + body.length, text: body });
  };
  const TERM = '。！？.!?';
  const CLOSE = '”’"\'」』）)';
  const isDigit = (c) => c >= '0' && c <= '9';
  let start = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (TERM.includes(ch)) {
      // 小数点不断句：3.14 / 1.5x
      if (ch === '.' && isDigit(src[i - 1]) && isDigit(src[i + 1])) continue;
      let j = i + 1;
      while (j < src.length && TERM.includes(src[j])) j++;
      while (j < src.length && CLOSE.includes(src[j])) j++;
      push(start, j);
      start = j;
      i = j - 1;
    } else if (ch === '\n') {
      push(start, i);
      start = i + 1;
    }
  }
  push(start, src.length);
  return out;
}

// 按空行分段，保留偏移；段落内单换行不算新段
export function paragraphSpans(text) {
  const src = String(text ?? '');
  if (!src) return [];
  const out = [];
  let from = 0;
  const push = (a, b) => {
    const raw = src.slice(a, b);
    const lead = raw.length - raw.trimStart().length;
    const body = raw.trim();
    if (body) out.push({ start: a + lead, end: a + lead + body.length, text: body });
  };
  for (const m of src.matchAll(/\r?\n[\t ]*(?:\r?\n)+/g)) {
    push(from, m.index);
    from = m.index + m[0].length;
  }
  push(from, src.length);
  return out;
}

// 结构标记：Markdown 标题与中文章节标题。命中时优先于向量
export function isHeading(text) {
  const t = String(text ?? '').trim();
  return /^#{1,6}\s+\S/.test(t) || /^第[一二三四五六七八九十百千0-9]+[章节篇部]/.test(t);
}

// 确定性哈希向量：只用于没有外部向量服务时的自检/兜底
export function hashEmbed(text, dims = 64) {
  const v = new Array(dims).fill(0);
  const s = String(text ?? '');
  const fnv = (tok) => {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  };
  for (let i = 0; i < s.length; i++) {
    v[fnv(s[i]) % dims] += 1;
    if (i + 1 < s.length) v[fnv(s.slice(i, i + 2)) % dims] += 0.5;
  }
  return v;
}

function normalize(vec) {
  if (!Array.isArray(vec) || !vec.length) return [];
  const n = Math.sqrt(vec.reduce((a, x) => a + x * x, 0));
  return n === 0 ? vec.map(() => 0) : vec.map((x) => x / n);
}

function dot(a, b) {
  if (!a?.length || a.length !== b?.length) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

// 相邻句子相似度骤降：绝对下限或相对跌幅，二者取或
export function similarityDrops(vectors, { dropRatio = 0.35, similarityFloor = 0.55 } = {}) {
  const vs = vectors.map(normalize);
  const out = [];
  let prev = null;
  for (let i = 1; i < vs.length; i++) {
    const sim = dot(vs[i - 1], vs[i]);
    const drop = prev === null ? 0 : prev - sim;
    if (sim < similarityFloor || drop >= dropRatio) out.push(i);
    prev = sim;
  }
  return out;
}

// 代价上界：句子数 × 向量维度 × 单次乘加开销。
// 句子向量未缓存时，嵌入 n 句是 n·d 次乘加，相邻扫描又是 (n−1)·d 次；
// 取最坏情况 2n·d，作为「句子数 × 维度 × 乘加开销」的上界。
export function costUpperBound(sentences, dims, { maddCost = 1e-9, includeEmbedding = true } = {}) {
  const n = Math.max(0, Number(sentences) || 0);
  const d = Math.max(0, Number(dims) || 0);
  const c = Math.max(0, Number(maddCost) || 0);
  const madds = n * d * (includeEmbedding ? 2 : 1);
  return { madds, seconds: madds * c };
}

// 上界与检索超时预算比：阈值 = 超时预算 / 查询频次
export function shouldRunSemantic({ sentences, dims, maddCost = 1e-9, budgetMs = 100, queriesPerSec = 1 } = {}) {
  const { madds, seconds } = costUpperBound(sentences, dims, { maddCost });
  const boundMs = seconds * 1000;
  const thresholdMs = queriesPerSec > 0 ? budgetMs / queriesPerSec : Infinity;
  return { madds, boundMs, thresholdMs, allowed: boundMs <= thresholdMs };
}

function sentenceIndexAt(sentences, pos) {
  return sentences.findIndex((s) => s.start <= pos && pos < s.end);
}

// 结构单元：每个标题句子开启新的一节
function structuralSections(sentences) {
  const sections = [];
  let from = 0;
  for (let i = 1; i < sentences.length; i++) {
    if (!isHeading(sentences[i].text)) continue;
    sections.push({ start: from, end: i });
    from = i;
  }
  if (sentences.length) sections.push({ start: from, end: sentences.length });
  return sections;
}

// 按句子包块：边界优先，加一句会超上限就先断，单句超长才按字符切
function packSentences(src, sentences, a, b, semanticCuts, { maxLen, minLen, paragraphs = [] }) {
  const out = [];
  const paraStarts = new Set([...paragraphs].filter((p) => p > a));
  const push = (x, y, reason, hard = false) => out.push({
    start: sentences[x].start, end: sentences[y - 1].end,
    text: src.slice(sentences[x].start, sentences[y - 1].end),
    sentenceStart: x, sentenceEnd: y, reason, hard,
  });
  let from = a;
  let i = a;
  while (i < b) {
    const single = i === from;
    const singleLen = sentences[i].end - sentences[i].start;
    const lenBefore = single ? 0 : sentences[i - 1].end - sentences[from].start;
    if (single && singleLen > maxLen) {
      // 一整页表格之类：一句就超上限，只能按字符硬切
      for (let p = sentences[i].start; p < sentences[i].end; p += maxLen) {
        out.push({
          start: p, end: Math.min(p + maxLen, sentences[i].end),
          text: src.slice(p, p + maxLen), sentenceStart: i, sentenceEnd: i + 1,
          reason: 'length', hard: true,
        });
      }
      i++;
      from = i;
      continue;
    }
    if (!single) {
      // 语义边界：句子相似度骤降处断，且受粒度下限约束
      if (lenBefore >= minLen && semanticCuts.has(i)) { push(from, i, 'semantic'); from = i; continue; }
      // 段落边界：仅在长度已到下限时才认，短段落留给打包
      if (lenBefore >= minLen && paraStarts.has(i)) { push(from, i, 'paragraph'); from = i; continue; }
      // 超上限：先断在当前位置，保证块不超长
      if (sentences[i].end - sentences[from].start > maxLen) {
        push(from, i, 'length');
        from = i;
        continue;
      }
    }
    i++;
  }
  if (from < b) {
    const reason = isHeading(sentences[from].text) ? 'heading' : 'end';
    push(from, b, reason);
  }
  return out;
}

// 切分计划：结构优先；纯向量模式才全程算句子向量
export function semanticPlan(text, {
  embed = hashEmbed,
  dims,
  maxLen = 800,
  minLen = 200,
  dropRatio = 0.35,
  similarityFloor = 0.55,
  structure = true,
  maddCost = 1e-9,
} = {}) {
  const src = String(text ?? '');
  const sentences = splitSentences(src);
  const stats = {
    sentences: sentences.length, sections: 0, oversizeSections: 0, oversizeSentences: 0, chunks: 0,
    sentencesEmbedded: 0, comparisons: 0,
    embeddingMadds: 0, comparisonMadds: 0, vectorMadds: 0,
    vectorSeconds: 0, dims: dims ?? 0,
    structuralScanChars: structure ? src.length : 0,
  };
  // 非法块长会让硬切步进为 0，直接返回空，与 fixedChunks 一致
  const limit = Number(maxLen);
  if (!Number.isFinite(limit) || limit <= 0) return { chunks: [], sentences, boundaries: [], stats };
  maxLen = Math.floor(limit);
  minLen = Number.isFinite(Number(minLen)) ? Math.max(0, Math.floor(Number(minLen))) : 0;
  if (!sentences.length) return { chunks: [], sentences, boundaries: [], stats };

  let dim = dims ?? 0;
  const vecCache = [];
  const vecAt = (i) => {
    if (!vecCache[i]) {
      const v = normalize(embed(sentences[i].text));
      if (!dim) dim = v.length;
      vecCache[i] = v;
      stats.sentencesEmbedded++;
      stats.embeddingMadds += v.length;
    }
    return vecCache[i];
  };
  const detectCuts = (a, b) => {
    const cuts = new Set();
    let prev = null;
    for (let i = a + 1; i < b; i++) {
      const sim = dot(vecAt(i - 1), vecAt(i));
      stats.comparisons++;
      stats.comparisonMadds += dim;
      // 相似度骤降：低于下限，或相对上一条跌幅够大
      if (sim < similarityFloor || (prev !== null && prev - sim >= dropRatio)) cuts.add(i);
      prev = sim;
    }
    return cuts;
  };

  const chunks = [];
  const sections = structure ? structuralSections(sentences) : [{ start: 0, end: sentences.length }];
  stats.sections = structure ? sections.length : 0;
  const paraAt = sentenceIndexAt.bind(null, sentences);
  for (const sec of sections) {
    const semantics = new Set();
    const paragraphs = new Set();
    if (!structure) {
      // 纯向量方案没有结构信息，整节都要算
      stats.oversizeSentences += sec.end - sec.start;
      for (const c of detectCuts(sec.start, sec.end)) semantics.add(c);
    } else {
      const spans = paragraphSpans(src)
        .map((p) => ({ x: paraAt(p.start), y: paraAt(Math.max(p.start, p.end - 1)) + 1 }))
        .filter(({ x, y }) => x >= sec.start && y <= sec.end && y > x);
      for (const { x, y } of spans) {
        if (x > sec.start) paragraphs.add(x);
        const paraLen = sentences[y - 1].end - sentences[x].start;
        if (paraLen <= maxLen) continue;
        // 混合方案：只有超长段落内才用向量，段落边界本身就是结构边界
        stats.oversizeSections++;
        stats.oversizeSentences += y - x;
        for (const c of detectCuts(x, y)) semantics.add(c);
      }
    }
    chunks.push(...packSentences(src, sentences, sec.start, sec.end, semantics,
      { maxLen, minLen, paragraphs }));
  }

  const boundaries = [...new Set(chunks.filter((c) => c.sentenceStart > 0).map((c) => c.sentenceStart))];
  stats.chunks = chunks.length;
  stats.dims = dim;
  stats.vectorMadds = stats.embeddingMadds + stats.comparisonMadds;
  stats.vectorSeconds = stats.vectorMadds * maddCost;
  return { chunks, sentences, boundaries, stats };
}

// 只要切分结果
export function semanticChunks(text, opts = {}) {
  return semanticPlan(text, opts).chunks;
}

// 边界质量：与参考边界按句子下标匹配，允许一定位置漂移
export function boundaryF1(detected, reference, { tolerance = 1 } = {}) {
  const refs = [...new Set(reference ?? [])].sort((a, b) => a - b);
  const dets = [...new Set(detected ?? [])].sort((a, b) => a - b);
  if (!refs.length && !dets.length) return { precision: 1, recall: 1, f1: 1 };
  if (!refs.length || !dets.length) return { precision: 0, recall: 0, f1: 0 };
  const used = new Set();
  let tp = 0;
  for (const r of refs) {
    let best = -1, bestDist = Infinity;
    for (const d of dets) {
      if (used.has(d)) continue;
      const dist = Math.abs(d - r);
      if (dist <= tolerance && dist < bestDist) { best = d; bestDist = dist; }
    }
    if (best >= 0) { used.add(best); tp++; }
  }
  const precision = tp / dets.length;
  const recall = tp / refs.length;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return { precision, recall, f1 };
}

// 按 质量提升/额外代价 排序；代价为 0 时正增益视为无穷好
export function rankByRatio(schemes) {
  return schemes
    .map((s) => {
      const gain = Number(s.gain) || 0;
      const extraCost = Math.max(0, Number(s.extraCost) || 0);
      const ratio = extraCost > 0 ? gain / extraCost : gain > 0 ? Infinity : 0;
      return { ...s, ratio };
    })
    .sort((a, b) => (b.ratio === a.ratio ? String(a.name).localeCompare(String(b.name)) : b.ratio - a.ratio));
}

// 两种边界方案对照：纯向量 vs 向量+结构标记。
// 基线是按段落切；额外代价只算为了找边界多花的那部分（向量计算），
// 段落扫描是两种方案都要做的事，不计入。
export function compareStrategies(text, {
  reference = [],
  embed = hashEmbed,
  dims,
  maxLen = 800,
  minLen = 200,
  dropRatio = 0.35,
  similarityFloor = 0.55,
  maddCost = 1e-9,
  tolerance = 1,
} = {}) {
  const sentences = splitSentences(text);
  const paraAt = sentenceIndexAt.bind(null, sentences);
  // 基线的边界是「除第一个内容段之外」的每个段落起点；首个段落即使前面有空行也不是边界
  const baseline = paragraphSpans(text)
    .slice(1)
    .map((p) => paraAt(p.start))
    .filter((i) => i > 0);
  const baseF1 = boundaryF1(baseline, reference, { tolerance }).f1;
  const common = { embed, dims, maxLen, minLen, dropRatio, similarityFloor, maddCost };
  const plans = {
    vector: semanticPlan(text, { ...common, structure: false }),
    hybrid: semanticPlan(text, { ...common, structure: true }),
  };
  const schemes = Object.entries(plans).map(([name, plan]) => {
    const quality = boundaryF1(plan.boundaries, reference, { tolerance }).f1;
    return {
      name, quality, baselineQuality: baseF1, gain: quality - baseF1,
      extraCost: plan.stats.vectorSeconds, chunks: plan.stats.chunks,
      sentencesEmbedded: plan.stats.sentencesEmbedded,
      vectorSeconds: plan.stats.vectorSeconds,
      boundaries: plan.boundaries,
    };
  });
  const ranked = rankByRatio(schemes);
  return { baseline: { boundaries: baseline, quality: baseF1 }, schemes: ranked, choice: ranked[0]?.name ?? null };
}
