
// 标点只能插入不能替换：每个编辑记录插入位置与字符，原文逐字保留
export function insert(words, marks) {
  const out = [];
  for (const w of words ?? []) {
    out.push({ ...w });
    const m = (marks ?? []).find((x) => x.afterWord === w.index);
    if (m) out.push({ text: m.mark, punct: true, afterWord: w.index });
  }
  return out;
}

// 回溯：渲染文本里的每个字符都要能映射回原始字符序号，插入的标点映射为 -1
export function sourceMap(tokens) {
  const map = [];
  let outPos = 0;
  for (const t of tokens ?? []) {
    for (let i = 0; i < String(t.text ?? '').length; i++) {
      map.push(t.punct ? -1 : (t.sourceIndex ?? t.index ?? 0));
      outPos++;
    }
  }
  return { map, length: outPos };
}

// 渲染：带标点的展示文本与逐字时间轴同时产出，时间只从原始词上取
export function render(tokens) {
  const text = (tokens ?? []).map((t) => t.text).join('');
  const timed = (tokens ?? []).filter((t) => !t.punct).map((t) => ({
    text: t.text, start: t.start, end: t.end,
  }));
  return { text, words: timed };
}

// 校验：去掉标点后必须与原始文本逐字相等，否则说明标点层替换了原文
export function verify(tokens, original) {
  const stripped = (tokens ?? []).filter((t) => !t.punct).map((t) => t.text).join('');
  return { ok: stripped === String(original ?? ''), stripped, original };
}
