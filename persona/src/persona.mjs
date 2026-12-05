
// 人格设定：语调选择、禁用表达、长度倾向、一致性检查
export function tone(style) {
  const table = {
    formal: { prefix: '', suffix: '', forbid: ['哈哈', '嗯', '呀'] },
    friendly: { prefix: '', suffix: '', forbid: [] },
    concise: { prefix: '', suffix: '', forbid: ['我觉得', '可能吧'] },
  };
  return table[style] ?? table.formal;
}

// 禁用：命中就替换，不能整段重写（用户会觉得莫名其妙）
export function sanitize(text, forbid) {
  let s = String(text ?? '');
  const hit = [];
  for (const w of forbid) {
    if (s.includes(w)) { hit.push(w); s = s.split(w).join(''); }
  }
  return { text: s, hit };
}

// 长度：不同人格的默认长度不同，但都不要超出上限
export function fitLength(text, { softMax = 300 } = {}) {
  const s = String(text ?? '');
  if (s.length <= softMax) return { text: s, trimmed: false };
  // 按句截断而不是按字，避免切在半句上
  const cut = s.slice(0, softMax);
  const lastStop = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('.'), cut.lastIndexOf('！'));
  return { text: lastStop > 0 ? cut.slice(0, lastStop + 1) : cut, trimmed: true };
}

// 一致性：同一会话里人格不能变来变去
export function consistent(history, current) {
  if (!history.length) return { ok: true };
  const mismatch = history.filter((h) => h.persona !== current);
  return { ok: mismatch.length === 0, mismatch: mismatch.length };
}
