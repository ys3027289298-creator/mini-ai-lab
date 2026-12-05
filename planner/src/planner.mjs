
// 任务规划：拆解、依赖排序、死循环检测、步骤预算
export function toposort(steps) {
  const ids = new Set(steps.map((s) => s.id));
  const indeg = new Map(steps.map((s) => [s.id, 0]));
  const deps = new Map();
  for (const s of steps) {
    const d = (s.needs ?? []).filter((x) => ids.has(x));
    deps.set(s.id, d);
    indeg.set(s.id, d.length);
  }
  const queue = steps.filter((s) => indeg.get(s.id) === 0).map((s) => s.id);
  const order = [];
  while (queue.length) {
    const id = queue.shift();
    order.push(id);
    for (const s of steps) {
      if (!(deps.get(s.id) ?? []).includes(id)) continue;
      const n = indeg.get(s.id) - 1;
      indeg.set(s.id, n);
      if (n === 0) queue.push(s.id);
    }
  }
  const cyclic = order.length !== steps.length ? steps.filter((s) => !order.includes(s.id)).map((s) => s.id) : [];
  return { order, cyclic };
}

// 预算：总步数和总耗时都要卡，超了要提前终止而不是做完才报
export function budgetExceeded(used, { maxSteps = 20, maxMs = 60000 } = {}) {
  if (used.steps > maxSteps) return { exceeded: true, reason: 'steps' };
  if (used.ms > maxMs) return { exceeded: true, reason: 'time' };
  const ratio = Math.max(used.steps / maxSteps, used.ms / maxMs);
  return { exceeded: false, remaining: { steps: maxSteps - used.steps, ms: maxMs - used.ms }, ratio };
}

// 重复检测：同一个动作连续出现超过阈值就判为原地打转
export function loopDetected(history, { window = 4, threshold = 3 } = {}) {
  const recent = history.slice(-window);
  const counts = new Map();
  for (const h of recent) counts.set(h, (counts.get(h) ?? 0) + 1);
  for (const [k, v] of counts) if (v >= threshold) return { loop: true, action: k, times: v };
  return { loop: false };
}

// 收敛：目标状态已达成时不该继续执行后续步骤
export function shouldStop(goalMet, remaining) {
  if (goalMet) return { stop: true, reason: 'goal_met', skipped: remaining };
  return { stop: false };
}
