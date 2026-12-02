
// 流式输出：增量解析、SSE 分帧、结构化 JSON 容错
export function createSseParser() {
  let buf = '';
  return {
    push(chunk) {
      buf += chunk;
      const out = [];
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const raw = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const ev = { event: 'message', data: '' };
        for (const line of raw.split('\n')) {
          if (line.startsWith('event:')) ev.event = line.slice(6).trim();
          else if (line.startsWith('data:')) ev.data += line.slice(5).trim();
        }
        out.push(ev);
      }
      return out;
    },
    get pending() { return buf.length; },
  };
}

// 增量拼接 JSON：未闭合时不要急着 parse
export function incrementalJson(text) {
  try { return { ok: true, value: JSON.parse(text) }; }
  catch (err) { return { ok: false, error: err.message, partial: text }; }
}

// 从流式文本里抽出完整对象：只返回已闭合的
export function harvestObjects(text) {
  const out = [];
  let depth = 0, start = -1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '{') { if (depth === 0) start = i; depth++; }
    else if (c === '}') {
      depth--;
      if (depth === 0 && start >= 0) {
        try { out.push(JSON.parse(text.slice(start, i + 1))); } catch { /* 忽略坏片段 */ }
        start = -1;
      }
    }
  }
  return out;
}
