
// 智能体编排：步骤规划、工具选择、失败回退、循环上限
export function plan(goal, tools) {
  if (!goal || !Array.isArray(tools)) return [];
  // 按关键词粗匹配，够用即可
  return tools
    .map((t) => ({ name: t.name, score: t.keywords.filter((k) => goal.includes(k)).length }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.name);
}

// 执行：每步失败可重试，整体有步数上限
export async function run(steps, { invoke, maxSteps = 10, maxRetry = 1, onStep } = {}) {
  const trace = [];
  let used = 0;
  for (const name of steps) {
    if (used >= maxSteps) return { ok: false, reason: 'step_limit', trace };
    used++;
    let last;
    let done = false;
    for (let i = 0; i <= maxRetry; i++) {
      try {
        const value = await invoke(name);
        trace.push({ name, ok: true, value });
        onStep?.({ name, ok: true });
        done = true;
        break;
      } catch (err) { last = err; trace.push({ name, ok: false, err: err.message }); }
    }
    if (!done) return { ok: false, reason: 'step_failed', failed: name, trace, error: last?.message };
  }
  return { ok: true, trace, used };
}

// 记忆窗口：只保留最近 N 轮，早的压缩成摘要
export function memoryWindow(rounds, { keep = 3 } = {}) {
  if (!Array.isArray(rounds) || keep <= 0) return { recent: [], summary: '' };
  const recent = rounds.slice(-keep);
  const older = rounds.slice(0, Math.max(0, rounds.length - keep));
  return { recent, summary: older.map((r) => r.summary ?? '').filter(Boolean).join('；') };
}
