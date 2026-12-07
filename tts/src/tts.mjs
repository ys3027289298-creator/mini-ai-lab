
// 语音合成：分句、停顿、语速、音色
export function split(text, { maxLen = 80 } = {}) {
  const out = [];
  for (const s of String(text ?? "").split(/(?<=[。！？.!?])/)) {
    if (!s) continue;
    if (s.length <= maxLen) { out.push(s); continue; }
    for (let i = 0; i < s.length; i += maxLen) out.push(s.slice(i, i + maxLen));
  }
  return out;
}

// 停顿：句间停顿比逗号长，长度由标点类型定出
export function pause(segment, { period = 400, comma = 150 } = {}) {
  if (/[。！？.!?]$/.test(segment)) return { ms: period };
  if (/[，,、]$/.test(segment)) return { ms: comma };
  return { ms: 0 };
}

// 语速：语速影响时长，时长等于字数除以每秒字数
export function duration(text, { charsPerSecond = 5 } = {}) {
  return { ms: Math.round(String(text ?? "").length / charsPerSecond * 1000) };
}

// 音色：音色列表要能按语言过滤，不能给出听不懂的音色
export function voice(voices, lang) {
  return (voices ?? []).filter((v) => !lang || String(v.lang).startsWith(String(lang)));
}
