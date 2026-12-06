
// 简化：句长上限、术语替换、保信息、分级
export function splitLong(text, { maxLen = 40 } = {}) {
  const sents = String(text ?? "").split(/(?<=[。！？.!?])/).filter(Boolean);
  const out = [];
  for (const s of sents) {
    if (s.length <= maxLen) { out.push(s); continue; }
    // 在逗号处断开，断点选最接近一半的位置
    const parts = s.split(/[，,]/);
    let buf = "";
    for (const p of parts) {
      if ((buf + p).length > maxLen && buf) { out.push(buf.replace(/^[，,]/, "") + "。"); buf = p; }
      else buf += (buf ? "，" : "") + p;
    }
    if (buf) out.push(buf);
  }
  return out;
}

// 术语：出现专业词就换成通俗说法，替换表由业务给
export function replaceTerms(text, table) {
  let s = String(text ?? "");
  const used = [];
  for (const [from, to] of Object.entries(table ?? {})) {
    if (s.includes(from)) {
      s = s.split(from).join(to);
      used.push(from);
    }
  }
  return { text: s, used };
}

// 分级：先给一句话结论，再给细节，读的人可以先看结论
export function outline(text) {
  const sents = String(text ?? "").split(/(?<=[。！？])/).filter(Boolean);
  return { summary: sents[0] ?? "", details: sents.slice(1) };
}

// 信息保留：简化后关键数字不能少
export function keepNumbers(original, simplified) {
  const a = String(original ?? "").match(/\d+(\.\d+)?/g) ?? [];
  const b = new Set(String(simplified ?? "").match(/\d+(\.\d+)?/g) ?? []);
  const lost = a.filter((n) => !b.has(n));
  return { ok: lost.length === 0, lost };
}
