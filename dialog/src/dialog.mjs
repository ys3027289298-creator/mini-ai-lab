
// 对话管理：轮次栈、话题切换、打断、超时重置
export function push(turns, turn, { maxTurns = 10 } = {}) {
  const t = [turn, ...turns];
  return { turns: t.slice(0, maxTurns), dropped: t.length > maxTurns ? t[t.length - 1] : null };
}

// 话题：新话题与当前话题差太多时不要沿用上下文，否则答非所问
export function topicChanged(prev, next, { threshold = 0.3 } = {}) {
  if (!prev || !next) return false;
  const a = new Set(String(prev)), b = new Set(String(next));
  let inter = 0;
  for (const c of a) if (b.has(c)) inter++;
  const sim = inter / Math.max(1, Math.min(a.size, b.size));
  return sim < threshold;
}

// 打断：用户中途换问题，把未完成的回答标记为中断，不要接着拼
export function interrupt(state) {
  if (!state.inProgress) return { interrupted: false };
  return { interrupted: true, partial: state.partial ?? '', reason: 'user_interrupt' };
}

// 超时：长时间没交互要清掉上下文，否则下次开口还带着旧话题
export function idleReset(lastAt, now, { timeoutMs = 600000 } = {}) {
  const idle = now - lastAt;
  return { reset: idle >= timeoutMs, idle };
}

// 上下文预算：太长的历史要摘要，但最近的几轮必须原文保留
export function select(turns, { keepRecent = 3, maxChars = 2000 } = {}) {
  const recent = turns.slice(0, keepRecent);
  const older = turns.slice(keepRecent);
  const used = recent.reduce((a, t) => a + String(t.text ?? '').length, 0);
  const room = Math.max(0, maxChars - used);
  const picked = [];
  let acc = 0;
  for (const t of older) {
    const n = String(t.text ?? '').length;
    if (acc + n > room) break;
    acc += n; picked.push(t);
  }
  return { recent, older: picked };
}
