
// 事实核查：断言抽取、支撑匹配、引用缺口、置信度
export function extractClaims(text) {
  return String(text ?? '')
    .split(/[。！？\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 4);
}

// 支撑判定：断言里的关键实体在证据里出现过就算被支撑
export function supported(claim, evidences) {
  const tokens = String(claim).match(/[\u4e00-\u9fff]{2,}|[A-Za-z0-9]+/g) ?? [];
  if (!tokens.length) return { ok: false, matched: 0 };
  const blob = evidences.join(' ');
  const matched = tokens.filter((t) => blob.includes(t)).length;
  return { ok: matched / tokens.length >= 0.5, matched, total: tokens.length };
}

// 引用缺口：有多少断言找不到证据，缺口率高说明在瞎编
export function citationGap(claims, evidences) {
  const unsupported = claims.filter((c) => !supported(c, evidences).ok);
  return { total: claims.length, unsupported: unsupported.length, ratio: claims.length ? unsupported.length / claims.length : 0, items: unsupported };
}

// 置信度：按支撑率折算，低置信的答案要标「仅供参考」
export function confidence(claims, evidences) {
  if (!claims.length) return 0;
  const ok = claims.filter((c) => supported(c, evidences).ok).length;
  return ok / claims.length;
}

// 两种生成方式：自由生成 + 事后核查，或强制按检索片段逐句拼装。
// 自由的读起来自然但风险高，拼装的受约束但生硬，按用途权衡。
export const GENERATION_MODES = {
  free: { risk: 'high', readability: 'high' },
  assembly: { risk: 'low', readability: 'low' },
};

export function fabricationRate(samples) {
  if (!samples?.length) return 0;
  const bad = samples.filter((s) => !s.supported).length;
  return bad / samples.length;
}

export function readability(samples) {
  if (!samples?.length) return 0;
  const sum = samples.reduce((a, s) => a + (s.readability ?? 0), 0);
  return sum / samples.length;
}

// 候选方案各算一次编造率与可读性，按这两项排序；都达标时优先可读性高的
export function rankModes(candidates, { maxFabrication = 0.1 } = {}) {
  return candidates
    .map((c) => ({
      mode: c.mode,
      fabrication: fabricationRate(c.samples),
      readability: readability(c.samples),
      acceptable: fabricationRate(c.samples) <= maxFabrication,
    }))
    .sort((a, b) => (a.acceptable === b.acceptable ? b.readability - a.readability : a.acceptable ? -1 : 1));
}

// 逐句来源：把每句落回证据来源，同一句里的内容不许跨来源拼接
function bigrams(s) {
  const t = String(s ?? '');
  const out = new Set();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}

// 证据被句子覆盖的比例；连续中文整句会被当成一个词，所以按字二元组比
function coveredBy(claim, text) {
  const ev = bigrams(text);
  if (!ev.size) return 0;
  const c = bigrams(claim);
  let hit = 0;
  for (const g of ev) if (c.has(g)) hit++;
  return hit / ev.size;
}

export function perSentenceSources(answer, evidences, { minCover = 0.6 } = {}) {
  const claims = extractClaims(answer);
  return claims.map((claim) => {
    const sources = evidences
      .filter((e) => Math.max(coveredBy(claim, e.text ?? e), coveredBy(e.text ?? e, claim)) >= minCover)
      .map((e) => e.id ?? e.source ?? null);
    return { claim, sources };
  });
}

// 跨来源拼接检测：一句话同时命中两个不同政策来源，很可能把两条政策拼在一起了
export function crossSourceMix(answer, evidences) {
  const per = perSentenceSources(answer, evidences);
  const mixed = per.filter((p) => new Set(p.sources).size > 1);
  return { mixed, ratio: per.length ? mixed.length / per.length : 0 };
}
