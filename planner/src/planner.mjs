
// 任务规划：拆解、依赖排序、死循环检测、步骤预算、验收判定、断点重试、重放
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

// 拆解粒度：一步一个动作一个结果；一步塞了多个动作或多个产出就是太粗，要拆开
export function granularityIssues(steps) {
  return steps
    .map((s) => ({ id: s.id, actions: s.actions?.length ?? 1, produces: s.produces?.length ?? 1 }))
    .filter((x) => x.actions > 1 || x.produces > 1);
}

// 验收条件由「下一步需要什么输入」反推：后继步 requires 的键，产出步必须真的产出来
export function acceptanceFor(steps) {
  const needed = new Map(steps.map((s) => [s.id, new Set(s.expect ?? [])]));
  for (const t of steps) {
    for (const key of t.requires ?? []) {
      for (const s of steps) {
        if (s.id !== t.id && (s.produces ?? []).includes(key)) needed.get(s.id).add(key);
      }
    }
  }
  return new Map([...needed].map(([id, set]) => [id, [...set]]));
}

const isEmpty = (v) =>
  v == null ||
  (typeof v === 'string' && v.length === 0) ||
  (Array.isArray(v) && v.length === 0) ||
  (typeof v === 'object' && Object.keys(v).length === 0);

// 完成判定：步骤完成当且仅当产出满足验收条件。
// 只看「有没有报错」会把「返回空结果但没报错」的步误判成完成
export function stepDone(output, accept = []) {
  if (isEmpty(output)) return false;
  return accept.every((k) => !isEmpty(output?.[k]));
}

// 幂等键：同一次运行里每步一个键，重跑整段时外部系统据此去重
export function idempotencyKey(runId, stepId) {
  return `${runId}:${stepId}`;
}

// 重试起点：从失败那步继续，已验收的步不重跑，避免外部系统里出现重复数据
export function resumeFrom(order, doneIds) {
  const done = new Set(doneIds);
  const idx = order.findIndex((id) => !done.has(id));
  return idx === -1 ? order.length : idx;
}

// 执行：按拓扑序跑，每步按验收条件判定，失败留下检查点，结束原因分清「达成目标」和「资源耗尽」
export async function execute(steps, { invoke, maxSteps = 20, maxMs = 60000, runId = 'run', checkpoint, now } = {}) {
  const clock = now ?? (() => Date.now());
  const { order, cyclic } = toposort(steps);
  if (cyclic.length) return { ok: false, reason: 'cyclic', cyclic };
  const accept = acceptanceFor(steps);
  const byId = new Map(steps.map((s) => [s.id, s]));
  const outputs = { ...(checkpoint?.outputs ?? {}) };
  const trace = [...(checkpoint?.trace ?? [])];
  const t0 = clock();
  let used = checkpoint?.used ?? 0;
  for (const id of order) {
    if (id in outputs) continue; // 断点续跑：已验收的步跳过
    const b = budgetExceeded({ steps: used + 1, ms: clock() - t0 }, { maxSteps, maxMs });
    if (b.exceeded) {
      return { ok: false, reason: 'budget_exhausted', by: b.reason, used, trace, checkpoint: { outputs, trace, used } };
    }
    used++;
    let output;
    try {
      output = await invoke(byId.get(id), { idempotencyKey: idempotencyKey(runId, id), inputs: outputs });
    } catch (err) {
      trace.push({ id, ok: false, err: err.message });
      return { ok: false, reason: 'step_error', failed: id, used, trace, checkpoint: { outputs, trace, used } };
    }
    if (!stepDone(output, accept.get(id))) {
      trace.push({ id, ok: false, err: 'acceptance_failed' });
      return { ok: false, reason: 'acceptance_failed', failed: id, used, trace, checkpoint: { outputs, trace, used } };
    }
    outputs[id] = output;
    trace.push({ id, ok: true });
  }
  return { ok: true, reason: 'goal_met', used, trace, outputs };
}

// 预先规划 vs 边走边规划：按任务对可控性、适应力的需求各算一次分，选总分高的
export function choosePlanning({ needControl = 0.5, needAdapt = 0.5 } = {}) {
  const profiles = {
    plan_ahead: { controllability: 0.9, adaptability: 0.3 }, // 可控但难应对意外
    reactive: { controllability: 0.4, adaptability: 0.9 }, // 灵活但容易跑偏
  };
  const ranked = Object.entries(profiles)
    .map(([mode, p]) => ({ mode, ...p, score: needControl * p.controllability + needAdapt * p.adaptability }))
    .sort((a, b) => b.score - a.score);
  return { pick: ranked[0].mode, ranked };
}

// 估算校准：拆解粒度、完成判定、重试起点这类结论，估计与实际的误差要控制在两成以内
export function withinTolerance(estimated, actual, tol = 0.2) {
  if (actual === 0) return estimated === 0;
  return Math.abs(estimated - actual) / Math.abs(actual) <= tol;
}

// 重放确定性：同一任务跑两次，步骤数和最终状态必须一致
export async function replay(steps, opts = {}, times = 2) {
  const runs = [];
  for (let i = 0; i < times; i++) runs.push(await execute(steps, { ...opts, runId: `${opts.runId ?? 'replay'}-${i}` }));
  const first = runs[0];
  const consistent = runs.every(
    (r) => r.used === first.used && r.reason === first.reason && JSON.stringify(r.outputs ?? null) === JSON.stringify(first.outputs ?? null),
  );
  return { consistent, used: first.used, reason: first.reason, runs };
}
