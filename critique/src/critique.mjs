
// 自我批判：问题分类、严重度、是否要重写、修订轮次上限
const SEVERITY = { factual: 3, logic: 3, incomplete: 2, style: 1, format: 1 };

export function grade(issue) {
  const s = SEVERITY[issue.type] ?? 1;
  // 影响结论的错误比表述问题严重得多
  return { ...issue, severity: s * (issue.affectsConclusion ? 2 : 1) };
}

export function shouldRewrite(issues, { threshold = 3 } = {}) {
  // 事实与逻辑错误都是 3 分，默认阈值取 3 才能让它们触发重写
  const graded = issues.map(grade);
  const max = graded.reduce((a, x) => Math.max(a, x.severity), 0);
  return { rewrite: max >= threshold, max, graded };
}

// 轮次：重写有成本，超过上限要接受当前结果并标注
export function nextRound(round, { maxRounds = 2 } = {}) {
  if (round >= maxRounds) return { stop: true, reason: 'max_rounds' };
  return { stop: false, round: round + 1 };
}

// 收敛：两轮之间问题集合没变化，说明改不动了，继续也没用
export function converged(prev, cur) {
  if (!prev) return false;
  const a = new Set(prev.map((x) => x.type));
  const b = new Set(cur.map((x) => x.type));
  if (a.size !== b.size) return false;
  for (const k of a) if (!b.has(k)) return false;
  return true;
}
