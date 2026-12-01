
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

// 失败恢复：可补偿步骤逆序回滚，不可补偿步骤靠检查点续跑。
// 一次人工介入约等于 3.5 个标准步的耗时：重跑 3 步仍更便宜，4 步就更贵，
// 所以重跑上限取 floor(3.5)=3。耗时变了就传 humanUnits 重算，别写死步数。
export const HUMAN_UNITS = 3.5;

// 中位数：偶数取中间两个的均值
function median(xs) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// 步骤表可以是数组、Map，或带 name 的对象。
// - 数组：顺序就是数组顺序，这是调用方显式给出的计划。
// - Map / 对象：没有 seq 时按名字定序，不读插入顺序，避免遍历顺序一变逆序就换。
// - 显式 seq 永远优先于上面两者，同 seq 再按名字兜底。
function normalizeSteps(steps) {
  const isArray = Array.isArray(steps);
  const raw = isArray
    ? steps.map((s, i) => ({ name: s.name, ...s, seq: Number.isInteger(s.seq) ? s.seq : i }))
    : steps instanceof Map
      ? [...steps.entries()].map(([name, s]) => ({ name, ...s }))
      : steps && typeof steps === 'object' ? Object.entries(steps).map(([name, s]) => ({ name, ...s }))
        : [];
  const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  // 没 seq 的 Map/对象步骤先按名字排，之后整体再按 seq 稳定排一次
  if (!isArray) raw.sort(byName);
  raw.sort((a, b) => {
    const sa = Number.isInteger(a.seq), sb = Number.isInteger(b.seq);
    if (sa && sb) return a.seq - b.seq || byName(a, b);
    if (sa !== sb) return sa ? -1 : 1;
    return byName(a, b);
  });
  // pos 是计划内的唯一位置，也是补偿排序的唯一依据
  return raw.map((s, pos) => ({ ...s, pos, seq: s.seq ?? pos }));
}

// 恢复计划：回滚边界 = 最近检查点；检查点按耗时切，不按固定步数硬切。
// 每段的重跑成本不超过一次人工介入；长任务单独成段，失败直接转人工。
// 给了 defaultCompensate 时，没写 compensate 的步骤也按可补偿处理。
export function recoveryPlan(steps, { humanUnits = HUMAN_UNITS, maxRerunSteps, defaultCompensate } = {}) {
  const list = normalizeSteps(steps);
  const n = list.length;
  if (!n) return { ok: false, reason: 'empty' };
  const isCompensable = (s) => typeof s.compensate === 'function' || typeof defaultCompensate === 'function';

  // 缺 duration 的按 1 个标准步算。任务类型的中位数只在单步没给耗时时兜底。
  const byKind = new Map();
  for (const s of list) {
    const kind = s.kind ?? 'standard';
    if (!byKind.has(kind)) byKind.set(kind, []);
    byKind.get(kind).push(Number.isFinite(s.duration) && s.duration > 0 ? s.duration : 1);
  }
  const baseDuration = Math.min(...[...byKind.values()].map(median));
  const budget = humanUnits * baseDuration;
  // 重跑步数上限由耗时比定出：k 步标准任务比一次人工介入便宜的最大 k
  const stepCap = Number.isInteger(maxRerunSteps) && maxRerunSteps > 0
    ? maxRerunSteps
    : Math.max(1, Math.floor(humanUnits));

  // 按任务类型分别定：每类的重跑上限 = 一次人工介入能买回多少步该类任务。
  // 长短任务混排时，不能用一个混合出来的数卡两头——短任务会浪费额度，长任务会超支。
  const durationOf = (s) => (Number.isFinite(s.duration) && s.duration > 0 ? s.duration : baseDuration);
  const perKind = {};
  for (const [kind, ds] of byKind) {
    const d = median(ds);
    const affordable = Math.floor(budget / d);
    perKind[kind] = {
      duration: d,
      maxRerun: Number.isInteger(maxRerunSteps) && maxRerunSteps > 0
        ? maxRerunSteps
        : Math.max(1, Math.min(stepCap, affordable)),
      // 一步就超过一次人工介入，长任务：自动重跑没有意义
      long: d > budget,
    };
  }
  const longKinds = new Set(Object.entries(perKind).filter(([, v]) => v.long).map(([k]) => k));

  // 检查点切在“段边界”上（位置 0..n 表示已完成的步数）。
  // 段长由耗时预算决定：回滚/重跑的成本是各步耗时之和，不是步数。
  // 统一耗时的流程下这等价于“每 3 步一刀”；长短混排时它会自动少放慢任务。
  // 显式给了 maxRerunSteps 才再叠加步数上限。
  const checkpoints = new Set([0, n]);
  let segTime = 0;
  let segCount = 0;
  for (let p = 0; p < n; p++) {
    const s = list[p];
    const kind = s.kind ?? 'standard';
    const d = durationOf(s);
    const nonCompensable = !isCompensable(s);
    const long = longKinds.has(kind);
    // 不可补偿和长任务的左右两侧都必须是检查点，回滚不能跨过去
    if (nonCompensable || long) {
      checkpoints.add(p).add(p + 1);
      segTime = 0;
      segCount = 0;
      continue;
    }
    const overTime = segCount > 0 && segTime + d > budget;
    const overCount = segCount > 0 && Number.isInteger(maxRerunSteps) && segCount + 1 > maxRerunSteps;
    if (overTime || overCount) {
      checkpoints.add(p);
      segTime = 0;
      segCount = 0;
    }
    segTime += d;
    segCount++;
  }

  const nonCompensable = list.filter((s) => !isCompensable(s));
  const medianPos = nonCompensable.length
    ? median(nonCompensable.map((s) => (n > 1 ? s.pos / (n - 1) : 0)))
    : null;

  return {
    ok: true,
    boundary: 'nearest_checkpoint',
    // 中位位置在前段：回滚到段起点代价大，更该靠检查点少退；
    // 在后段：回滚范围本来就小，补偿更划算。两种情况都停在最近检查点。
    boundaryReason: medianPos === null ? 'no_non_compensable'
      : medianPos < 0.5 ? 'non_compensable_early' : 'non_compensable_late',
    maxRerunSteps: stepCap,
    budget,
    baseDuration,
    perKind,
    longKinds: [...longKinds],
    // 长任务没有自动重跑，人工介入是唯一出路；这是故意留的中间态
    longTaskPolicy: 'needs_human',
    checkpoints: [...checkpoints].sort((a, b) => a - b),
    steps: list.map((s) => ({
      name: s.name,
      pos: s.pos,
      seq: s.seq,
      kind: s.kind ?? 'standard',
      duration: durationOf(s),
      compensable: isCompensable(s),
      // 执行器要拿到每一步自己的逆操作，不能只靠全局 compensate
      compensate: s.compensate,
    })),
    stats: {
      steps: n,
      nonCompensable: nonCompensable.length,
      nonCompensableMedianPos: medianPos,
      compensableRatio: (n - nonCompensable.length) / n,
    },
  };
}

// 补偿顺序：只按 pos 倒序，pos 来自恢复计划里的唯一顺序。
// 同一份计划重放多少次，逆序都一致；不读 Map 的遍历顺序。
export function compensationOrder(records) {
  return [...records].sort((a, b) => b.pos - a.pos);
}

function nearestCheckpoint(cps, i) {
  let best = 0;
  for (const c of cps) if (c <= i && c > best) best = c;
  return best;
}

// 执行：成功落检查点；失败回退到最近检查点，逆序补偿后重跑。
// 回滚深度超过重跑上限就停下转人工，不再继续自动恢复。
export async function runRecoverable(steps, {
  invoke, compensate, maxRetry = 0, onStep,
  humanUnits = HUMAN_UNITS, maxRerunSteps,
  maxRecoveries = 3,
} = {}) {
  const plan = recoveryPlan(steps, { humanUnits, maxRerunSteps, defaultCompensate: compensate });
  if (!plan.ok) return { ok: false, reason: plan.reason, trace: [] };
  const list = plan.steps;
  const cps = new Set(plan.checkpoints);
  const trace = [];
  let done = [];
  let i = 0;
  let recoveries = 0;

  while (i < list.length) {
    const step = list[i];
    // 不可补偿步骤失败不能重试：重试等于把不可逆动作再做一遍，
    // 而且会盖掉失败现场，人工就没法判断它到底做没做。
    const retries = step.compensable ? maxRetry : 0;
    let last;
    let ok = false;
    for (let r = 0; r <= retries; r++) {
      try {
        const value = await invoke(step.name);
        done.push({ pos: step.pos, name: step.name, value, compensate: step.compensate });
        trace.push({ name: step.name, ok: true, value });
        onStep?.({ name: step.name, ok: true });
        ok = true;
        break;
      } catch (err) {
        last = err;
        trace.push({ name: step.name, ok: false, err: err.message });
      }
    }
    if (ok) {
      i++;
      if (cps.has(i)) trace.push({ checkpoint: i });
      continue;
    }

    // 长任务失败不自动重跑：状态停在检查点，交人工决定重试还是跳过。
    // 不可补偿步骤失败也不能自动恢复：跨不过去，只能转人工。
    if (plan.longKinds.includes(step.kind) || !step.compensable) {
      return { ok: false, reason: 'needs_human', failed: step.name, error: last?.message, trace, plan };
    }

    const cp = nearestCheckpoint(cps, i);
    const rolled = list.slice(cp, i);
    // 先看代价再决定要不要逆序补偿：跨不过检查点就交人工，别先拆了再说。
    // 判定用耗时：回滚 k 步的成本是这 k 步耗时之和，超过一次人工介入就不划算。
    const rollCost = rolled.reduce((a, s) => a + s.duration, 0);
    if (rollCost > plan.budget) {
      return { ok: false, reason: 'needs_human', failed: step.name, error: last?.message, trace, plan };
    }
    const undo = compensationOrder(done.filter((x) => x.pos >= cp));
    for (const rec of undo) {
      const fn = rec.compensate ?? compensate;
      if (fn) await fn(rec);
      trace.push({ name: rec.name, compensated: true });
    }
    done = done.filter((x) => x.pos < cp);
    trace.push({ rollback: { from: i, to: cp, steps: rolled.map((x) => x.name) } });

    if (++recoveries > maxRecoveries) {
      return { ok: false, reason: 'needs_human', failed: step.name, error: last?.message, trace, plan };
    }
    i = cp;
  }
  return { ok: true, trace, plan };
}

// 记忆窗口：只保留最近 N 轮，早的压缩成摘要
export function memoryWindow(rounds, { keep = 3 } = {}) {
  if (!Array.isArray(rounds) || keep <= 0) return { recent: [], summary: '' };
  const recent = rounds.slice(-keep);
  const older = rounds.slice(0, Math.max(0, rounds.length - keep));
  return { recent, summary: older.map((r) => r.summary ?? '').filter(Boolean).join('；') };
}
