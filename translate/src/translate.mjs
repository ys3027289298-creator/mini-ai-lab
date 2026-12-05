
// 翻译：语言识别、占位符保护、术语一致、长度预算
export function detectLang(text) {
  const s = String(text ?? '');
  if (!s.trim()) return 'unknown';
  const cjk = (s.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latin = (s.match(/[a-zA-Z]/g) ?? []).length;
  if (cjk === 0 && latin === 0) return 'unknown';
  return cjk > latin ? 'zh' : 'en';
}

// 占位符：翻译时不能翻，也不能被模型改写，要换成不透明标记再还原
export function protect(text) {
  const slots = [];
  const out = String(text ?? '').replace(/\{[^{}]+\}|%[sd]|%\{\w+\}|\$\{\w+\}/g, (m) => {
    slots.push(m);
    return `\u0000${slots.length - 1}\u0000`;
  });
  return { text: out, slots };
}

export function restore(text, slots) {
  return String(text ?? '').replace(/\u0000(\d+)\u0000/g, (m, i) => slots[+i] ?? m);
}

// 术语：同一术语在同一批里必须译成同一个词，否则读起来像两个人翻的
export function glossaryCheck(pairs, terms) {
  // 只管一件事：出现了术语的译文里，必须包含规定的译法。
  // 不要先按上一次的译法去重，否则第一次译错了反而不报。
  const bad = [];
  for (const [src, dst] of pairs) {
    for (const t of terms) {
      if (!src.includes(t.from)) continue;
      if (!dst.includes(t.to)) bad.push({ term: t.from, expected: t.to, got: dst });
    }
  }
  return bad;
}

// 长度预算：译文比原文长太多会撑破界面，要能提前发现
export function lengthRatio(src, dst, { maxRatio = 1.6 } = {}) {
  const a = String(src ?? '').length;
  const b = String(dst ?? '').length;
  if (a === 0) return { ratio: 0, overBudget: false };
  const ratio = b / a;
  return { ratio, overBudget: ratio > maxRatio };
}
