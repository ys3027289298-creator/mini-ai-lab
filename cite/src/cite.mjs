
// 引用溯源：片段定位、引用编号、未引用检出
export function buildCitations(chunks, usedIds) {
  const byId = new Map(chunks.map((c) => [c.id, c]));
  return usedIds
    .filter((id) => byId.has(id))
    .map((id, i) => {
      const c = byId.get(id);
      return {
        index: i + 1,
        id,
        source: c.source ?? null,
        // 引用要能落到具体段落，而不是只落到整篇文档
        loc: { paragraph: c.paragraph ?? null, start: c.start ?? null, end: c.end ?? null },
        snippet: (c.text ?? '').slice(0, 40),
      };
    });
}

// 回答里出现 [1][2] 这类标记，要能对上引用表
export function extractMarkers(answer) {
  const out = [];
  for (const m of String(answer).matchAll(/\[(\d+)\]/g)) out.push(Number(m[1]));
  return [...new Set(out)].sort((a, b) => a - b);
}

// 引用了不存在的编号是错误，必须报出来
export function validateMarkers(answer, citations) {
  const valid = new Set(citations.map((c) => c.index));
  const used = extractMarkers(answer);
  const missing = used.filter((i) => !valid.has(i));
  const unused = citations.map((c) => c.index).filter((i) => !used.includes(i));
  return { ok: missing.length === 0, missing, unused };
}

// 溯源可点击：把 marker 换成带链接的文本
export function linkify(answer, citations) {
  const byIndex = new Map(citations.map((c) => [c.index, c]));
  return String(answer).replace(/\[(\d+)\]/g, (all, n) => {
    const c = byIndex.get(Number(n));
    if (!c) return all;
    return `[${n}](${c.source ?? '#'})`;
  });
}

// 按句切分，标注覆盖率的分母是句子数而不是段落数
export function splitSentences(text) {
  const s = String(text ?? '').trim();
  if (!s) return [];
  return s.split(/(?<=[。！？!?；;])\s*|\n+/).map((x) => x.trim()).filter(Boolean);
}

// 标注覆盖率 = 有标注的句子数 / 总句子数
export function annotatedCoverage(answer) {
  const sentences = splitSentences(answer);
  const annotated = sentences.filter((s) => extractMarkers(s).length > 0).length;
  return {
    total: sentences.length,
    annotated,
    ratio: sentences.length ? annotated / sentences.length : 0,
    uncited: sentences.filter((s) => extractMarkers(s).length === 0),
  };
}

// 生成时约束：标注不出来的内容不输出
export function dropUnannotated(answer) {
  return splitSentences(answer).filter((s) => extractMarkers(s).length > 0).join('');
}

// 引用是否指向具体段落：有段号，或至少有精确的字符区间
export function isAnchored(citation) {
  const loc = citation?.loc;
  if (!loc) return false;
  if (typeof loc.paragraph === 'number') return true;
  return typeof loc.start === 'number' && typeof loc.end === 'number' && loc.end > loc.start;
}

export function anchoring(citations) {
  const missing = citations.filter((c) => !isAnchored(c)).map((c) => c.id);
  return {
    ok: missing.length === 0,
    total: citations.length,
    ratio: citations.length ? (citations.length - missing.length) / citations.length : 0,
    missing,
  };
}

// 严格度由用途定：政策、金额、法条必须逐句有标注且落到段落
export const CITATION_POLICIES = {
  strict: { minAnnotated: 1, requireAnchor: true },
  standard: { minAnnotated: 0.9, requireAnchor: true },
  relaxed: { minAnnotated: 0.7, requireAnchor: false },
};

const STRICT_PURPOSES = ['policy', 'regulation', 'amount', 'price', 'legal', 'law', '政策', '法规', '金额', '价格', '法条'];
const RELAXED_PURPOSES = ['chat', 'faq', 'smalltalk', '闲聊', '客服问候'];

export function policyFor(purpose) {
  const p = String(purpose ?? '').toLowerCase();
  if (STRICT_PURPOSES.some((t) => p.includes(t))) return CITATION_POLICIES.strict;
  if (RELAXED_PURPOSES.some((t) => p.includes(t))) return CITATION_POLICIES.relaxed;
  return CITATION_POLICIES.standard;
}

// 生成后门禁：低于阈值（可接受的无依据陈述比例）就整段重生成，而不是只删掉坏句
export function checkCitation(answer, citations, { purpose = 'standard', acceptableUnsupported, policy } = {}) {
  const p = policy ?? policyFor(purpose);
  const acc = acceptableUnsupported === undefined ? 1 - p.minAnnotated : Math.min(1, Math.max(0, acceptableUnsupported));
  const minAnnotated = 1 - acc;
  const cover = annotatedCoverage(answer);
  const markers = validateMarkers(answer, citations);
  const anchor = anchoring(citations);
  const unsupportedRatio = cover.total ? cover.uncited.length / cover.total : 1;
  const ratioOk = cover.total > 0 && unsupportedRatio <= acc + 1e-12;
  const ok = ratioOk && markers.missing.length === 0 && (!p.requireAnchor || anchor.ok);
  return {
    ok,
    regenerate: !ok,
    ratio: cover.ratio,
    unsupportedRatio,
    minAnnotated,
    uncited: cover.uncited,
    missing: markers.missing,
    anchor,
  };
}

// 引用签名：同一批问句重放两次，签名必须一致
export function citationSignature(citations) {
  return citations.map((c) => `${c.id}@${c.loc?.paragraph ?? c.loc?.start ?? ''}`).join('|');
}

export function sameCitations(a, b) {
  return citationSignature(a) === citationSignature(b);
}
