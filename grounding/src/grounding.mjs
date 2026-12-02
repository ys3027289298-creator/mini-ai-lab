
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
