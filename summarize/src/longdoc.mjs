
// 长文档摘要：先全局后局部的两阶段流程、压缩比规划、要点覆盖/可信度评价
//
// 背景：按段落切分、每段独立压缩再拼接，每段都保住了本段重点，
// 但「跨段的主线」在任何单段里都不突出，合起来没有主线。
// 因此流程反过来：先在全文层面抽出要点清单，再按要点回原文找支撑。

// ---- 压缩比 ----------------------------------------------------------------

// 压缩比 = 压缩后长度 / 原长度。上限由模型一次能吃多少（容量）定出：
// 先扣掉提示词和留给输出的额度，剩下能容纳的压缩长度再除以原长。
// 比值越小压得越狠：太狠丢细节，太松又放不下，容量是硬约束。
export function compressionRatio(originalLen, { capacity, promptOverhead = 0, outputBudget = 0 } = {}) {
  if (originalLen <= 0) return 0;
  const usable = capacity - promptOverhead - outputBudget;
  if (usable <= 0) return 0;
  return Math.min(1, usable / originalLen);
}

// 冗余度：跨句重复的字符占比。冗余多的文档可以压得狠，
// 冗余少又超长时，单轮硬压必然丢细节，要改走分块处理再合并。
export function redundancyRatio(sentences) {
  const seen = new Set();
  let repeated = 0;
  let total = 0;
  for (const s of sentences) {
    total += s.length;
    const key = s.trim();
    if (seen.has(key)) repeated += s.length;
    else seen.add(key);
  }
  return total ? repeated / total : 0;
}

// 压缩规划：依据「原文能否整体放下」和「冗余占比」选路线。
// - 放得下：直接整体处理，不必压缩；
// - 放不下但冗余够高：单轮压缩即可达到目标比（重复内容先被折掉）；
// - 放不下且冗余不足：单轮压不到目标比，改 map-reduce，分块压再合并。
export function planCompression(originalLen, { capacity, promptOverhead = 0, outputBudget = 0, sentences = [] }) {
  const ratio = compressionRatio(originalLen, { capacity, promptOverhead, outputBudget });
  if (originalLen <= capacity - promptOverhead) {
    return { mode: 'none', ratio, redundancy: redundancyRatio(sentences) };
  }
  const redundancy = redundancyRatio(sentences);
  // 冗余能折掉的比例若已覆盖「需要砍掉的部分」，单轮就够
  const needCut = 1 - ratio;
  const mode = redundancy + 1e-9 >= needCut ? 'single' : 'mapreduce';
  return { mode, ratio, redundancy };
}

// ---- 分块处理再合并 ---------------------------------------------------------

// map-reduce：每个块独立压成中间稿（map），再把中间稿合并成统一稿（reduce）。
// compress/reduce 由调用方注入模型调用，这里只负责切分与串接，便于离线测试。
export function mapReduceCompress(chunks, compress, reduce) {
  if (!chunks.length) return { partial: [], merged: '' };
  const partial = chunks.map((c) => compress(c));
  return { partial, merged: reduce(partial) };
}

// ---- 两阶段摘要 -------------------------------------------------------------

// 阶段二：按要点回原文找支撑。用字符二元组 Jaccard 衡量要点与块的相关性，
// 跨块命中的要点正是「跨段主线」——它不依赖任何单段，而由多段共同支撑。
export function findSupport(points, chunks, { threshold = 0.08 } = {}) {
  return points.map((p, i) => {
    const grams = bigrams(p);
    const support = [];
    chunks.forEach((c, ci) => {
      const sim = jaccard(grams, bigrams(c));
      if (sim >= threshold) support.push({ chunk: ci, score: sim });
    });
    support.sort((a, b) => b.score - a.score);
    return { id: i, point: p, support };
  });
}

// 两阶段：先抽全局要点（extractPoints 基于已能整体放下的压缩稿），
// 再回原文每个块里找支撑，最后按要点成稿，而不是按段落拼接。
export function twoStageSummarize(compressed, chunks, extractPoints, { threshold = 0.08 } = {}) {
  const points = extractPoints(compressed);
  const grounded = findSupport(points, chunks, { threshold });
  const summary = grounded
    .map((g) => (g.support.length ? g.point : null))
    .filter(Boolean)
    .join('\n');
  return { points: grounded, summary };
}

// ---- 评价 ------------------------------------------------------------------

// 要点覆盖率：参考要点里有多少在摘要中得到体现。
// 注意反例：只按「每段都被提到」判断覆盖，主线永远出不来——
// 段落是局部单位，主线是跨段的，必须对着全局要点清单核覆盖。
export function pointCoverage(referencePoints, summary) {
  if (!referencePoints.length) return 0;
  const sum = referencePoints.reduce((a, p) => a + overlap(p, summary), 0);
  return sum / referencePoints.length;
}

// 可信度：摘要中的每条说法能否在原文找到支撑，返回无支撑的说法（即幻觉）。
// 好摘要本就该和原文「不像」，所以相似度不能当质量指标；要单独查忠实度。
export function unsupportedClaims(claims, source, { threshold = 0.08 } = {}) {
  const srcGrams = bigrams(source);
  return claims
    .map((c, i) => ({ id: i, claim: c, support: jaccard(bigrams(c), srcGrams) }))
    .filter((x) => x.support < threshold);
}

// 摘要与原文的相似度：仅作对照。相似度高往往是直接抄了原话，
// 抄得越像越说明没有真正压缩，不能拿它当好摘要的判据。
export function summarySimilarity(summary, source) {
  return jaccard(bigrams(summary), bigrams(source));
}

// ---- 字符级工具 -------------------------------------------------------------

function bigrams(text) {
  const s = String(text ?? '').replace(/\s+/g, '');
  const set = new Set();
  if (s.length < 2) return s ? new Set([s]) : set;
  for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
  return set;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

// 覆盖度用包含度而非 Jaccard：衡量「要点的内容有多少进了摘要」，
// 摘要比要点长不扣分，分母固定是要点自身的二元组数。
function overlap(point, summary) {
  const grams = bigrams(point);
  if (!grams.size) return summary.includes(point) ? 1 : 0;
  let hit = 0;
  for (const g of grams) if (bigrams(summary).has(g)) hit++;
  return hit / grams.size;
}
