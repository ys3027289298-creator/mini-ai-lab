
// 多轮对话：轮次裁剪、话题、引用、打断
export function trim(history, { maxTurns = 10, keepFirst = true } = {}) {
  if (history.length <= maxTurns) return { turns: history, trimmed: 0 };
  const head = keepFirst ? history.slice(0, 1) : [];
  const tail = history.slice(history.length - (maxTurns - head.length));
  return { turns: [...head, ...tail], trimmed: history.length - head.length - tail.length };
}

// 话题：新问题与历史的相似度低于阈值就切话题，阈值由业务对误切的容忍度定出
export function switchTopic(prev, next, { threshold = 0.2 } = {}) {
  const a = new Set(String(prev ?? "").split(/\s+/).filter(Boolean));
  const b = new Set(String(next ?? "").split(/\s+/).filter(Boolean));
  if (!a.size || !b.size) return { switched: true, score: 0 };
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const score = inter / (a.size + b.size - inter);
  return { switched: score < threshold, score };
}

// 引用：回答里引用了哪几轮要记下来，否则事后无法溯源
export function cite(answer, history) {
  return history.filter((h) => h.text && String(answer).includes(h.text.slice(0, 8))).map((h) => h.id);
}

// 打断：用户中途打断时，未说完的部分要标记为未完成
export function interrupt(turn, at) {
  return { ...turn, interrupted: true, at, complete: false };
}
