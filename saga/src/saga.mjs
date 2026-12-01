// 补偿事务（Saga）编排器：每步配一对正向操作与补偿动作，正向失败时按稳定逆序补偿已成功的前缀。
// 设计要点对应题面：
// 1. 不可补偿的步骤（发邮件、无反向接口的第三方调用）分类管理：稳定地排到链尾，或先跑 precheck。
// 2. 链式可靠性用「单步失败率 p × 需要补偿的步数 n」估计失败乘积，成功率下界 = 1 - p*n；
//    乘积超过前滚判据就不再加长补偿链，改短事务加人工。
// 3. 补偿带版本号（receipt.version + VersionedStore 乐观校验），记录被后续步骤改过就拒绝盲补，转人工。
// 4. 补偿本身失败不中断：记一条待人工处理的清单，继续补偿前面的步骤，最后聚合返回。
// 5. 补偿顺序只由步骤的显式 order（数组则用下标）决定，与步骤表的插入/遍历顺序无关；同一失败序列重放结果一致。

// 三个结论数（默认策略参数，均可在 runSaga / assessChain 里覆盖）
export const COMPENSATION_SUCCESS_LOWER_BOUND = 0.95; // 补偿成功率下界：p=0.01、n=5 时 1 - 0.01*5 = 0.95
export const MAX_RETRIES = 3; // 重试次数上限：正向步骤首次执行之外最多重试 3 次（共 4 次调用）
export const ROLL_FORWARD_PRODUCT_LIMIT = 0.05; // 前滚判据：剩余链 p*n <= 0.05（成功率下界 >= 0.95）才前滚/补偿，超过则短事务加人工

// 推导用的默认假设：单步（含补偿动作）失败率 1%，典型订单链 5 个可补偿步骤
export const DEFAULT_STEP_FAILURE_RATE = 0.01;
export const TYPICAL_CHAIN_STEPS = 5;

export const DEFAULT_POLICY = Object.freeze({
  compensationSuccessLowerBound: COMPENSATION_SUCCESS_LOWER_BOUND,
  maxRetries: MAX_RETRIES,
  rollForwardProductLimit: ROLL_FORWARD_PRODUCT_LIMIT,
  stepFailureRate: DEFAULT_STEP_FAILURE_RATE,
  typicalChainSteps: TYPICAL_CHAIN_STEPS,
});

// 版本冲突：补偿拿着正向留下的版本号去改记录，但记录已被别的步骤/外部流程改过
export class VersionConflictError extends Error {
  constructor({ id, expectedVersion, actualVersion }) {
    super(`版本冲突：记录 ${id} 补偿期望版本 ${expectedVersion}，当前版本 ${actualVersion}`);
    this.name = 'VersionConflictError';
    this.code = 'VERSION_CONFLICT';
    this.recordId = id;
    this.expectedVersion = expectedVersion;
    this.actualVersion = actualVersion;
  }
}

export class SagaPlanError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SagaPlanError';
    this.code = 'SAGA_PLAN_INVALID';
  }
}

// ---- 可靠性算术：题面给的下界模型 p*n -------------------------------------------------

// 链式失败乘积（小概率下等于「至少一次补偿失败」的概率估计，也是并集上界 n*p）
export function failureProduct(perStepFailureRate, stepCount) {
  const p = Number(perStepFailureRate);
  const n = Number(stepCount);
  if (!Number.isFinite(p) || !Number.isFinite(n) || p < 0 || n < 0) {
    throw new RangeError('failureProduct: 失败率与步数必须是非负有限数');
  }
  return p * n;
}

// 补偿成功率下界 = 1 - p*n，夹到 [0,1]
export function successLowerBound(perStepFailureRate, stepCount) {
  return Math.max(0, Math.min(1, 1 - failureProduct(perStepFailureRate, stepCount)));
}

// 评估一条补偿链：乘积、成功率下界、是否守住 0.95、以及链太长时的处置建议
export function assessChain({
  compensatableCount,
  failureRate = DEFAULT_STEP_FAILURE_RATE,
  successFloor = COMPENSATION_SUCCESS_LOWER_BOUND,
  productLimit = ROLL_FORWARD_PRODUCT_LIMIT,
} = {}) {
  const product = failureProduct(failureRate, compensatableCount);
  const bound = successLowerBound(failureRate, compensatableCount);
  const exceedsLimit = product > productLimit + 1e-12;
  return {
    compensatableCount: Number(compensatableCount),
    failureRate,
    product,
    bound,
    successFloor,
    productLimit,
    meetsFloor: bound >= successFloor - 1e-12,
    // 乘积超过阈值：不要继续加长补偿链，改成短事务加人工
    recommendation: exceedsLimit ? 'short_transaction_manual' : 'compensation_chain',
  };
}

// 前滚判据：剩余正向/前滚路径的 p*n 不超过阈值才允许继续前滚
export function shouldRollForward({
  remainingSteps,
  failureRate = DEFAULT_STEP_FAILURE_RATE,
  productLimit = ROLL_FORWARD_PRODUCT_LIMIT,
} = {}) {
  const product = failureProduct(failureRate, remainingSteps);
  return { rollForward: product <= productLimit + 1e-12, product, limit: productLimit };
}

// ---- 步骤表规范化与稳定排序 -------------------------------------------------------------

function compareId(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// 把数组 / Map / 普通对象形式的步骤表规范化成带稳定 seq 的描述符数组。
// 排序键：显式 order 优先；数组缺省用下标（数组本身就是声明顺序）；
// 键值表（Map/对象）缺省 order 时按 id 字典序——不依赖键的插入/遍历顺序。
export function normalizePlan(plan) {
  let entries;
  let kind;
  if (Array.isArray(plan)) {
    kind = 'array';
    entries = plan.map((step, index) => ({ key: String(index), step, index }));
  } else if (plan instanceof Map) {
    kind = 'map';
    entries = [...plan.entries()].map(([key, step], index) => ({ key: String(key), step, index }));
  } else if (plan && typeof plan === 'object') {
    kind = 'object';
    entries = Object.entries(plan).map(([key, step], index) => ({ key, step, index }));
  } else {
    throw new SagaPlanError('plan 必须是步骤数组，或 { 步骤id: 步骤 } 的 Map/对象');
  }

  const seen = new Set();
  const steps = entries.map(({ key, step, index }) => {
    const id = String(step?.id ?? (kind === 'array' ? `step_${index}` : key));
    if (!step || typeof step !== 'object' || typeof step.run !== 'function') {
      throw new SagaPlanError(`步骤 ${id} 缺少 run 函数：每个步骤必须是带 run 的对象`);
    }
    if (seen.has(id)) throw new SagaPlanError(`步骤 id 重复：${id}`);
    seen.add(id);

    const hasExplicitOrder = Number.isFinite(step.order);
    // seq 越小越先执行；键值表无显式 order 时给 Infinity，靠 id 字典序兜底
    const seq = hasExplicitOrder ? step.order : kind === 'array' ? index : Number.POSITIVE_INFINITY;
    return {
      id,
      label: typeof step.label === 'string' && step.label ? step.label : id,
      order: hasExplicitOrder ? step.order : index,
      seq,
      idTie: id,
      compensable: step.compensable !== false, // 只有显式 compensable:false 才算不可补偿
      precheck: typeof step.precheck === 'function' ? step.precheck : null,
      run: step.run,
      compensate: typeof step.compensate === 'function' ? step.compensate : null,
      maxRetries: Number.isInteger(step.maxRetries) && step.maxRetries >= 0 ? step.maxRetries : null,
    };
  });

  // 稳定排序：seq 升序，并列按 id；Array.prototype.sort 在 Node 18 上稳定
  steps.sort((a, b) => (a.seq - b.seq) || compareId(a.idTie, b.idTie));
  return steps;
}

// 安全排布：可补偿步骤保持规范顺序在前，不可补偿步骤稳定地挪到链尾（同类内顺序不变）
export function safetyPartition(steps) {
  const compensatable = steps.filter((s) => s.compensable);
  const nonCompensatable = steps.filter((s) => !s.compensable);
  return [...compensatable, ...nonCompensatable];
}

// 实际执行顺序（默认把不可补偿步骤放最后）
export function resolveExecutionOrder(plan, { safeOrdering = true } = {}) {
  const canonical = normalizePlan(plan);
  return safeOrdering ? safetyPartition(canonical) : canonical;
}

// 静态检查：返回问题清单（不抛错，运行时会放进 warnings）
export function validatePlan(plan) {
  const steps = normalizePlan(plan);
  const issues = [];
  for (const [i, step] of steps.entries()) {
    if (step.compensable && !step.compensate) {
      issues.push({
        code: 'missing_compensator',
        severity: 'warning',
        stepId: step.id,
        message: `步骤 ${step.id} 声明可补偿但没有 compensate 动作，失败后只能转人工`,
      });
    }
    if (!step.compensable) {
      const hasLaterCompensable = steps.slice(i + 1).some((s) => s.compensable);
      if (hasLaterCompensable && !step.precheck) {
        issues.push({
          code: 'non_compensatable_needs_tail_or_precheck',
          severity: 'warning',
          stepId: step.id,
          message: `不可补偿步骤 ${step.id} 后面还有可补偿步骤，且没有 precheck；应放到链尾或加预检查`,
        });
      }
    }
  }
  return issues;
}

// 纯函数：给定已成功的步骤 id 集合，返回稳定的补偿逆序（与表遍历顺序无关）。
// 这是题面稳定性要求的核心：同样的成功/失败序列，重放多少次顺序都一样。
export function planCompensationOrder(plan, succeededIds = [], { safeOrdering = true } = {}) {
  const ordered = resolveExecutionOrder(plan, { safeOrdering });
  const succeeded = new Set([...(succeededIds ?? [])].map(String));
  return ordered.filter((s) => succeeded.has(s.id)).map((s) => s.id).reverse();
}

// ---- 带版本号的记录存储 ---------------------------------------------------------------

const clone = (v) => (v === undefined ? undefined : structuredClone(v));

export class VersionedStore {
  constructor(initial = {}) {
    this._records = new Map();
    for (const [id, data] of Object.entries(initial)) {
      this._records.set(String(id), { version: 1, data: clone(data) });
    }
  }

  get(id) {
    const rec = this._records.get(String(id));
    return rec ? { id: String(id), version: rec.version, data: clone(rec.data) } : undefined;
  }

  has(id) {
    return this._records.has(String(id));
  }

  // 正向写入：新建版本号从 1 开始，每次修改 +1；可选 expectedVersion 做 CAS
  mutate(id, updater, { expectedVersion } = {}) {
    const key = String(id);
    const cur = this._records.get(key);
    if (expectedVersion !== undefined && (cur?.version ?? 0) !== expectedVersion) {
      throw new VersionConflictError({ id: key, expectedVersion, actualVersion: cur?.version ?? 0 });
    }
    const next = typeof updater === 'function' ? updater(cur ? clone(cur.data) : undefined) : updater;
    const version = cur ? cur.version + 1 : 1;
    this._records.set(key, { version, data: clone(next) });
    return { id: key, version };
  }

  // 补偿写入：receipt 是正向步骤返回的 { id, version }。
  // 只有记录当前版本仍等于正向留下的版本时才执行逆向函数；否则拒绝并抛 VersionConflictError，
  // 由编排器聚合成人工清单——绝不能只拿主键把逆向操作盖到被后续步骤改过的记录上。
  compensate(id, receipt, inverse) {
    const key = String(id);
    const expected = receipt?.version;
    const cur = this._records.get(key);
    if (expected !== undefined && (cur?.version ?? 0) !== expected) {
      throw new VersionConflictError({ id: key, expectedVersion: expected, actualVersion: cur?.version ?? 0 });
    }
    if (!cur) {
      throw new VersionConflictError({ id: key, expectedVersion: expected ?? 0, actualVersion: 0 });
    }
    const next = typeof inverse === 'function' ? inverse(clone(cur.data), receipt) : inverse;
    if (next === null || next === undefined) {
      this._records.delete(key);
      return { id: key, version: 0, deleted: true };
    }
    const version = cur.version + 1;
    this._records.set(key, { version, data: clone(next) });
    return { id: key, version };
  }

  snapshot() {
    const out = {};
    for (const [id, rec] of this._records) out[id] = clone(rec.data);
    return out;
  }

  versions() {
    const out = {};
    for (const [id, rec] of this._records) out[id] = rec.version;
    return out;
  }
}

// ---- 待人工处理清单 --------------------------------------------------------------------

export function createManualQueue({ now = () => Date.now() } = {}) {
  const items = [];
  let seq = 0;
  return {
    add(entry) {
      const item = { id: `MAN-${++seq}`, at: now(), ...entry };
      items.push(item);
      return item;
    },
    list() {
      return items.map((x) => ({ ...x }));
    },
    get size() {
      return items.length;
    },
  };
}

// ---- 重试（仅用于正向步骤；补偿失败按题面直接聚合，不在这里吞掉） --------------------------

export function backoffDelay(attempt, { base = 10, factor = 2, cap = 1000 } = {}) {
  return Math.min(cap, base * Math.pow(factor, Math.max(0, attempt)));
}

function isRetryableError(err) {
  if (!err || typeof err !== 'object') return true;
  if (err.retryable === false) return false;
  if (err.retryable === true) return true;
  if (typeof err.status === 'number') return err.status === 408 || err.status === 429 || err.status >= 500;
  return true; // 没有明确不可重试标记的，按瞬时故障处理
}

function errorInfo(err) {
  if (!err) return { name: 'Error', message: String(err) };
  const info = { name: err.name || 'Error', message: err.message || String(err) };
  if (err.code !== undefined) info.code = err.code;
  if (err.status !== undefined) info.status = err.status;
  if (err.retryable !== undefined) info.retryable = err.retryable;
  return info;
}

async function tryForwardStep(step, ctx, { maxRetries, sleep, onRetry }) {
  const limit = step.maxRetries ?? maxRetries;
  let attempts = 0;
  let lastError;
  for (let attempt = 0; attempt <= limit; attempt += 1) {
    attempts += 1;
    try {
      const value = await step.run(ctx);
      return { ok: true, value, attempts };
    } catch (err) {
      lastError = err;
      if (attempt === limit || !isRetryableError(err)) break;
      await sleep(backoffDelay(attempt));
      onRetry?.({ stepId: step.id, retried: attempt + 1 });
    }
  }
  return { ok: false, attempts, error: errorInfo(lastError) };
}

// ---- 主编排器 ---------------------------------------------------------------------------

function nowId(now) {
  return `saga-${now()}`;
}

// 执行一次补偿事务。返回结构化结果（业务失败不抛成异常，方便调用方落库/重试/人工处理）：
// status: success | precheck_failed | chain_too_long | failed | compensated | needs_manual
// 注意：补偿阶段出问题绝不把流程简单标成 failed 卡死，而是 needs_manual + 聚合清单。
export async function runSaga(plan, options = {}) {
  const {
    maxRetries = MAX_RETRIES,
    failureRate = DEFAULT_STEP_FAILURE_RATE,
    productLimit = ROLL_FORWARD_PRODUCT_LIMIT,
    successFloor = COMPENSATION_SUCCESS_LOWER_BOUND,
    safeOrdering = true,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now = () => Date.now(),
    store = new VersionedStore(),
    manualQueue = null,
    onManualItem = null,
    runId,
    chainLimitAction = 'warn', // 'warn'：只在 assessment/warnings 里给建议；'reject'：乘积超阈值直接返回 chain_too_long，不跑任何步骤
  } = options;

  const canonical = normalizePlan(plan);
  const execution = safeOrdering ? safetyPartition(canonical) : canonical;
  const byId = new Map(execution.map((s) => [s.id, s]));
  const id = runId ?? nowId(now);

  const assessment = assessChain({
    compensatableCount: canonical.filter((s) => s.compensable).length,
    failureRate,
    productLimit,
    successFloor,
  });
  const policy = { maxRetries, failureRate, productLimit, successFloor, safeOrdering, chainLimitAction };

  const warnings = validatePlan(canonical).map((issue) => `${issue.stepId}: ${issue.message}`);

  const manualItems = [];
  const emitManual = (entry) => {
    const item = { id: `MAN-${manualItems.length + 1}`, runId: id, at: now(), ...entry };
    manualItems.push(item);
    if (manualQueue && typeof manualQueue.add === 'function') {
      try { manualQueue.add(item); } catch { /* 外部清单落库失败不影响补偿主流程 */ }
    }
    try { onManualItem?.(item); } catch { /* 回调失败不影响主流程 */ }
    return item;
  };

  const ctx = { store, now, runId: id };
  const forwardIds = execution.map((s) => s.id);

  // 设计期判据落地：补偿链失败乘积超过前滚阈值时，按题面应改成短事务加人工，
  // 而不是继续加长补偿链。默认只告警；chainLimitAction:'reject' 时在任何副作用之前拦下。
  if (assessment.recommendation === 'short_transaction_manual') {
    warnings.push(`补偿链 p*n=${assessment.product} 超过判据 ${productLimit}（成功率下界 ${assessment.bound} < ${successFloor}），应改成短事务加人工`);
    if (chainLimitAction === 'reject') {
      return {
        runId: id,
        status: 'chain_too_long',
        executed: [],
        compensated: [],
        manualItems: [],
        precheckFailures: [],
        failure: null,
        order: { forward: forwardIds, compensation: [] },
        assessment,
        policy,
        warnings,
        store,
      };
    }
  }

  // 阶段 0：预检查。所有带 precheck 的步骤先过一遍（不可补偿步骤的预检查是「保证它不会失败」的安全网），
  // 任一不过就不触发任何正向副作用。
  const precheckFailures = [];
  for (const step of execution) {
    if (!step.precheck) continue;
    try {
      await step.precheck(ctx);
    } catch (err) {
      precheckFailures.push({ stepId: step.id, error: errorInfo(err) });
    }
  }
  if (precheckFailures.length > 0) {
    return {
      runId: id,
      status: 'precheck_failed',
      executed: [],
      compensated: [],
      manualItems: [],
      precheckFailures,
      failure: null,
      order: { forward: forwardIds, compensation: [] },
      assessment,
      policy,
      warnings,
      store,
    };
  }

  // 阶段 1：正向执行（带重试），失败即停，记录触发失败的步骤
  const journal = [];
  let failure = null;
  for (const step of execution) {
    const outcome = await tryForwardStep(step, ctx, {
      maxRetries,
      sleep,
      onRetry: ({ stepId, retried }) => {
        warnings.push(`步骤 ${stepId} 第 ${retried} 次重试`);
      },
    });
    if (outcome.ok) {
      journal.push({ id: step.id, label: step.label, order: step.order, ok: true, attempts: outcome.attempts, result: outcome.value });
    } else {
      journal.push({ id: step.id, label: step.label, order: step.order, ok: false, attempts: outcome.attempts, error: outcome.error });
      failure = { stepId: step.id, error: outcome.error, attempts: outcome.attempts };
      break;
    }
  }

  if (!failure) {
    return {
      runId: id,
      status: 'success',
      executed: journal,
      compensated: [],
      manualItems: [],
      precheckFailures: [],
      failure: null,
      order: { forward: forwardIds, compensation: [] },
      assessment,
      policy,
      warnings,
      store,
    };
  }

  // 阶段 2：逆序补偿已成功的前缀。顺序取成功日志的逆序（= 规范执行序的逆序），
  // 不依赖步骤表遍历；任一补偿失败都聚合进 manualItems，然后继续补偿更早的步骤。
  const succeeded = journal.filter((j) => j.ok);
  const compensationOrder = succeeded.map((j) => j.id).reverse();
  const compensationJournal = [];

  for (const entry of [...succeeded].reverse()) {
    const step = byId.get(entry.id) ?? canonical.find((s) => s.id === entry.id);
    if (!step.compensable) {
      emitManual({
        kind: 'non_compensatable_side_effect',
        stepId: entry.id,
        message: `步骤 ${entry.id} 不可补偿，已产生的副作用无法撤回（如邮件已发出、第三方接口无反向操作），需前滚或人工处理`,
      });
      compensationJournal.push({ id: entry.id, ok: false, skipped: 'non_compensatable' });
      continue;
    }
    if (!step.compensate) {
      emitManual({
        kind: 'missing_compensator',
        stepId: entry.id,
        message: `步骤 ${entry.id} 没有补偿动作，副作用需要人工核对`,
      });
      compensationJournal.push({ id: entry.id, ok: false, skipped: 'missing_compensator' });
      continue;
    }
    try {
      const result = await step.compensate(ctx, entry.result);
      compensationJournal.push({ id: entry.id, ok: true, result });
    } catch (err) {
      const isVersion = err?.code === 'VERSION_CONFLICT';
      emitManual({
        kind: isVersion ? 'version_conflict' : 'compensation_failed',
        stepId: entry.id,
        message: `步骤 ${entry.id} 补偿失败：${err?.message ?? String(err)}`,
        error: errorInfo(err),
        ...(isVersion
          ? { version: { expected: err.expectedVersion, actual: err.actualVersion } }
          : {}),
      });
      compensationJournal.push({ id: entry.id, ok: false, error: errorInfo(err) });
    }
  }

  const status = manualItems.length > 0
    ? 'needs_manual'
    : succeeded.length === 0
      ? 'failed' // 第一步就失败、没有任何已成功副作用需要补偿
      : 'compensated'; // 已成功前缀全部逆序补偿干净

  return {
    runId: id,
    status,
    executed: journal,
    compensated: compensationJournal,
    manualItems,
    precheckFailures: [],
    failure,
    order: { forward: forwardIds, compensation: compensationOrder },
    assessment,
    policy,
    warnings,
    store,
  };
}

// 绑定计划的编排器工厂：先规范化一次（配置错误尽早暴露），run 时可覆盖选项
export function createSaga(plan, options = {}) {
  const canonical = normalizePlan(plan);
  return {
    plan: canonical,
    order: resolveExecutionOrder(canonical, { safeOrdering: options.safeOrdering ?? true }).map((s) => s.id),
    assess(overrides = {}) {
      return assessChain({
        compensatableCount: canonical.filter((s) => s.compensable).length,
        ...options,
        ...overrides,
      });
    },
    run(overrides = {}) {
      return runSaga(canonical, { ...options, ...overrides });
    },
  };
}
