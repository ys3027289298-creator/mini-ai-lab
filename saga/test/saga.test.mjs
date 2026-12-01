
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  COMPENSATION_SUCCESS_LOWER_BOUND,
  MAX_RETRIES,
  ROLL_FORWARD_PRODUCT_LIMIT,
  DEFAULT_STEP_FAILURE_RATE,
  failureProduct,
  successLowerBound,
  assessChain,
  shouldRollForward,
  normalizePlan,
  planCompensationOrder,
  validatePlan,
  VersionedStore,
  VersionConflictError,
  createManualQueue,
  backoffDelay,
  runSaga,
  createSaga,
} from '../src/saga.mjs';

const noSleep = async () => {};
const fixedNow = () => 0;

// 电商订单世界：订单、库存、支付三个可补偿步骤各自持有独立版本化记录，
// 最后是不可补偿的确认邮件（带 precheck）。
function orderWorld(opts = {}) {
  const store = new VersionedStore({ 'sku:SKU-1': { sku: 'SKU-1', stock: 10 } });
  const emails = [];
  const compLog = [];
  const calls = {};
  const count = (name) => { calls[name] = (calls[name] ?? 0) + 1; return calls[name]; };

  const plan = [
    {
      id: 'createOrder', order: 1,
      run: async (ctx) => {
        count('createOrder');
        return ctx.store.mutate('order:1001', () => ({ id: '1001', status: 'created', amount: 99 }));
      },
      compensate: async (ctx, receipt) => {
        compLog.push('createOrder');
        return ctx.store.compensate('order:1001', receipt, () => null);
      },
    },
    {
      id: 'reserveStock', order: 2,
      run: async (ctx) => {
        count('reserveStock');
        return ctx.store.mutate('sku:SKU-1', (d) => ({ ...d, stock: d.stock - 1 }));
      },
      compensate: async (ctx, receipt) => {
        compLog.push('reserveStock');
        return ctx.store.compensate('sku:SKU-1', receipt, (d) => ({ ...d, stock: d.stock + 1 }));
      },
    },
    {
      id: 'chargePayment', order: 3,
      run: async (ctx) => {
        count('chargePayment');
        if (opts.chargeFails) {
          throw opts.chargeError ?? Object.assign(new Error('支付网关 500'), { status: 500 });
        }
        return ctx.store.mutate('pay:P-1', () => ({ id: 'P-1', status: 'charged', amount: 99 }));
      },
      compensate: async (ctx, receipt) => {
        compLog.push('chargePayment');
        return ctx.store.compensate('pay:P-1', receipt, () => null);
      },
    },
    {
      id: 'sendEmail', order: 4, compensable: false,
      precheck: async () => {
        if (opts.badEmail) throw new Error('收件人邮箱格式不合法');
      },
      run: async () => {
        count('sendEmail');
        emails.push({ to: 'buyer@example.com', kind: 'order-confirmation' });
        return { sent: true };
      },
    },
  ];
  return { store, emails, compLog, calls, plan };
}

// ---- 三个结论数与可靠性算术 ---------------------------------------------------------------

test('三个结论数取工程默认值：成功率下界 0.95、重试上限 3、前滚乘积判据 0.05', () => {
  assert.equal(COMPENSATION_SUCCESS_LOWER_BOUND, 0.95);
  assert.equal(MAX_RETRIES, 3);
  assert.equal(ROLL_FORWARD_PRODUCT_LIMIT, 0.05);
  assert.equal(DEFAULT_STEP_FAILURE_RATE, 0.01);
});

test('成功率下界由 p*n 推出：p=0.01、n=5 时乘积 0.05、下界 0.95', () => {
  assert.ok(Math.abs(failureProduct(0.01, 5) - 0.05) < 1e-12);
  assert.ok(Math.abs(successLowerBound(0.01, 5) - 0.95) < 1e-12);
});

test('5 步补偿链乘积恰好压在阈值上，评估为可继续的补偿链', () => {
  const a = assessChain({ compensatableCount: 5 });
  assert.ok(Math.abs(a.product - 0.05) < 1e-12);
  assert.ok(Math.abs(a.bound - 0.95) < 1e-12);
  assert.equal(a.meetsFloor, true);
  assert.equal(a.recommendation, 'compensation_chain');
});

test('链长到 20 步时 p*n=0.2 超过阈值，建议短事务加人工', () => {
  const a = assessChain({ compensatableCount: 20 });
  assert.ok(Math.abs(a.product - 0.2) < 1e-12);
  assert.equal(a.recommendation, 'short_transaction_manual');
  assert.equal(a.meetsFloor, false);
});

test('前滚判据按剩余步数的乘积判定', () => {
  assert.equal(shouldRollForward({ remainingSteps: 3 }).rollForward, true); // 0.03
  assert.equal(shouldRollForward({ remainingSteps: 10 }).rollForward, false); // 0.10
  assert.equal(shouldRollForward({ remainingSteps: 5 }).rollForward, true); // 0.05 含边界
});

test('backoffDelay 指数增长并封顶', () => {
  assert.equal(backoffDelay(0, { base: 10 }), 10);
  assert.equal(backoffDelay(3, { base: 10, factor: 2 }), 80);
  assert.equal(backoffDelay(10, { base: 10, cap: 100 }), 100);
});

// ---- 稳定补偿顺序（题面硬性要求） ---------------------------------------------------------

test('步骤表以不同插入顺序/不同容器给出，补偿逆序完全相同', () => {
  const defs = {
    a: { order: 1, run: async () => {} },
    b: { order: 2, run: async () => {} },
    c: { order: 3, run: async () => {} },
    d: { order: 4, run: async () => {} },
  };
  const inOrder = { ...defs };
  const shuffled = {};
  for (const k of ['d', 'b', 'a', 'c']) shuffled[k] = defs[k];
  const asMap = new Map([['d', defs.d], ['a', defs.a], ['c', defs.c], ['b', defs.b]]);
  const succeeded = ['a', 'b', 'c', 'd'];
  const want = ['d', 'c', 'b', 'a'];
  assert.deepEqual(planCompensationOrder(inOrder, succeeded), want);
  assert.deepEqual(planCompensationOrder(shuffled, succeeded), want);
  assert.deepEqual(planCompensationOrder(asMap, succeeded), want);
  assert.deepEqual(planCompensationOrder(shuffled, succeeded, { safeOrdering: false }), want);
});

test('无显式 order 的键值表按 id 字典序稳定排序，不依赖遍历顺序', () => {
  const make = (keys) => {
    const t = {};
    for (const k of keys) t[k] = { run: async () => {} };
    return t;
  };
  const t1 = make(['zebra', 'alpha', 'middle']);
  const t2 = make(['middle', 'zebra', 'alpha']);
  const want = ['zebra', 'middle', 'alpha']; // 规范正序 alpha,middle,zebra 的逆序
  assert.deepEqual(planCompensationOrder(t1, ['zebra', 'alpha', 'middle']), want);
  assert.deepEqual(planCompensationOrder(t2, ['zebra', 'alpha', 'middle']), want);
  assert.deepEqual(normalizePlan(t1).map((s) => s.id), ['alpha', 'middle', 'zebra']);
});

test('同一失败序列重放两次、步骤表遍历顺序不同：执行序与补偿逆序逐 id 一致', async () => {
  const makeTable = (insertOrder, useMap = false) => {
    const defs = {
      createOrder: {
        order: 1,
        run: async (ctx) => ctx.store.mutate('order:1', () => ({})),
        compensate: async (ctx, r) => ctx.store.compensate('order:1', r, () => null),
      },
      reserve: {
        order: 2,
        run: async (ctx) => ctx.store.mutate('sku:1', (d) => ({ stock: (d?.stock ?? 10) - 1 })),
        compensate: async (ctx, r) => ctx.store.compensate('sku:1', r, (d) => ({ stock: d.stock + 1 })),
      },
      pay: { order: 3, run: async () => { throw new Error('支付失败序列'); } },
      email: { order: 4, compensable: false, precheck: async () => {}, run: async () => { throw new Error('不该执行'); } },
    };
    if (useMap) {
      const m = new Map();
      for (const k of insertOrder) m.set(k, defs[k]);
      return m;
    }
    const t = {};
    for (const k of insertOrder) t[k] = defs[k];
    return t;
  };

  const r1 = await runSaga(makeTable(['createOrder', 'reserve', 'pay', 'email']), {
    maxRetries: 0, sleep: noSleep, now: fixedNow, runId: 'replay-1',
  });
  const r2 = await runSaga(makeTable(['email', 'pay', 'reserve', 'createOrder']), {
    maxRetries: 0, sleep: noSleep, now: fixedNow, runId: 'replay-2',
  });
  const r3 = await runSaga(makeTable(['email', 'createOrder', 'pay', 'reserve'], true), {
    maxRetries: 0, sleep: noSleep, now: fixedNow, runId: 'replay-3',
  });

  const wantForward = ['createOrder', 'reserve', 'pay', 'email'];
  const wantComp = ['reserve', 'createOrder'];
  for (const r of [r1, r2, r3]) {
    assert.deepEqual(r.order.forward, wantForward);
    assert.deepEqual(r.order.compensation, wantComp);
    assert.equal(r.status, 'compensated');
  }
});

// ---- 端到端：正常提交与失败回滚 -------------------------------------------------------------

test('全部步骤成功：状态 success，副作用落地，邮件发出', async () => {
  const w = orderWorld();
  const r = await runSaga(w.plan, { sleep: noSleep, now: fixedNow, runId: 'ok', store: w.store });
  assert.equal(r.status, 'success');
  assert.deepEqual(r.order.forward, ['createOrder', 'reserveStock', 'chargePayment', 'sendEmail']);
  assert.equal(r.manualItems.length, 0);
  assert.equal(w.emails.length, 1);
  assert.equal(w.store.get('sku:SKU-1').data.stock, 9);
  assert.equal(w.store.get('order:1001').data.status, 'created');
  assert.equal(w.store.get('pay:P-1').data.status, 'charged');
  assert.equal(r.policy.maxRetries, MAX_RETRIES);
  assert.equal(r.policy.productLimit, ROLL_FORWARD_PRODUCT_LIMIT);
  assert.ok(Math.abs(r.assessment.bound - successLowerBound(DEFAULT_STEP_FAILURE_RATE, 3)) < 1e-12);
});

test('支付失败（重试耗尽）：按逆序补偿库存与订单，状态完全还原，邮件未发', async () => {
  const w = orderWorld({ chargeFails: true });
  const r = await runSaga(w.plan, { maxRetries: 0, sleep: noSleep, now: fixedNow, runId: 'rollback', store: w.store });

  assert.equal(r.status, 'compensated');
  assert.equal(r.manualItems.length, 0);
  assert.equal(r.failure.stepId, 'chargePayment');
  assert.equal(r.failure.attempts, 1);
  assert.deepEqual(r.order.compensation, ['reserveStock', 'createOrder']);
  assert.deepEqual(w.compLog, ['reserveStock', 'createOrder']);
  assert.deepEqual(r.executed.filter((e) => e.ok).map((e) => e.id), ['createOrder', 'reserveStock']);

  assert.equal(w.store.get('sku:SKU-1').data.stock, 10);
  assert.equal(w.store.has('order:1001'), false);
  assert.equal(w.store.has('pay:P-1'), false);
  assert.equal(w.emails.length, 0);
});

test('第一步就失败且无前序副作用：状态 failed 并带失败详情', async () => {
  const plan = [{ id: 'only', run: async () => { throw new Error('起不来'); } }];
  const r = await runSaga(plan, { maxRetries: 0, sleep: noSleep, now: fixedNow });
  assert.equal(r.status, 'failed');
  assert.equal(r.failure.stepId, 'only');
  assert.equal(r.manualItems.length, 0);
  assert.deepEqual(r.order.compensation, []);
});

// ---- 重试 ---------------------------------------------------------------------------------

test('瞬时失败按上限重试：前两次失败、第三次成功', async () => {
  let n = 0;
  const plan = [{
    id: 'flaky',
    run: async () => {
      n += 1;
      if (n < 3) throw Object.assign(new Error('503'), { status: 503 });
      return 'ok';
    },
  }];
  const r = await runSaga(plan, { maxRetries: 3, sleep: noSleep, now: fixedNow });
  assert.equal(r.status, 'success');
  assert.equal(n, 3);
  assert.equal(r.executed[0].attempts, 3);
});

test('默认重试上限 3：持续失败共调用 4 次，随后补偿前序步骤', async () => {
  let calls = 0;
  const comps = [];
  const plan = [
    { id: 'a', order: 1, run: async () => ({ v: 1 }), compensate: async () => comps.push('a') },
    { id: 'always', order: 2, run: async () => { calls += 1; throw new Error('boom'); } },
  ];
  const r = await runSaga(plan, { sleep: noSleep, now: fixedNow });
  assert.equal(calls, 4);
  assert.equal(r.executed[1].attempts, 4);
  assert.equal(r.status, 'compensated');
  assert.deepEqual(comps, ['a']);
});

test('retryable:false 的错误不重试', async () => {
  let calls = 0;
  const plan = [{
    id: 'bad',
    run: async () => { calls += 1; throw Object.assign(new Error('参数非法'), { retryable: false }); },
  }];
  const r = await runSaga(plan, { maxRetries: 3, sleep: noSleep, now: fixedNow });
  assert.equal(calls, 1);
  assert.equal(r.status, 'failed');
  assert.equal(r.failure.error.retryable, false);
});

// ---- 不可补偿步骤与人工清单 ---------------------------------------------------------------

test('不可补偿步骤已生效后才失败：记非补偿副作用清单，同时继续补偿可补偿步骤', async () => {
  const w = orderWorld({ chargeFails: true });
  // 把邮件插到支付之前（模拟不满足「不可补偿放最后」的步骤表），并关闭安全重排
  const plan = [w.plan[0], w.plan[1], w.plan[3], w.plan[2]]
    .map((s, i) => ({ ...s, order: i + 1 }));
  const r = await runSaga(plan, { maxRetries: 0, safeOrdering: false, sleep: noSleep, now: fixedNow, store: w.store });

  assert.equal(r.status, 'needs_manual');
  assert.equal(w.emails.length, 1); // 邮件副作用真实存在
  assert.equal(r.manualItems.length, 1);
  assert.equal(r.manualItems[0].kind, 'non_compensatable_side_effect');
  assert.equal(r.manualItems[0].stepId, 'sendEmail');
  assert.match(r.manualItems[0].message, /无法撤回/);

  assert.deepEqual(r.order.compensation, ['sendEmail', 'reserveStock', 'createOrder']);
  assert.deepEqual(w.compLog, ['reserveStock', 'createOrder']); // 可补偿步骤照样逆序撤销
  assert.equal(w.store.get('sku:SKU-1').data.stock, 10);
  assert.equal(w.store.has('order:1001'), false);
});

test('默认安全排布把声明在前面的不可补偿步骤稳定移到链尾，失败时它还没执行', async () => {
  const w = orderWorld({ chargeFails: true });
  const plan = [w.plan[3], w.plan[0], w.plan[1], w.plan[2]]
    .map((s, i) => ({ ...s, order: i + 1 })); // 声明序：邮件、订单、库存、支付
  const r = await runSaga(plan, { maxRetries: 0, sleep: noSleep, now: fixedNow, store: w.store });

  assert.deepEqual(r.order.forward, ['createOrder', 'reserveStock', 'chargePayment', 'sendEmail']);
  assert.equal(w.emails.length, 0);
  assert.equal(r.status, 'compensated');
  assert.deepEqual(r.order.compensation, ['reserveStock', 'createOrder']);
});

test('补偿动作本身失败：聚合进清单且不中断，更早的步骤仍被补偿', async () => {
  const log = [];
  const plan = [
    { id: 'A', order: 1, run: async () => 'a', compensate: async () => { log.push('A'); } },
    {
      id: 'B', order: 2, run: async () => 'b',
      compensate: async () => { log.push('B'); throw new Error('补偿库连接失败'); },
    },
    { id: 'C', order: 3, run: async () => 'c', compensate: async () => { log.push('C'); } },
    { id: 'boom', order: 4, run: async () => { throw new Error('正向失败'); } },
  ];
  const r = await runSaga(plan, { maxRetries: 0, sleep: noSleep, now: fixedNow });

  assert.equal(r.status, 'needs_manual');
  assert.deepEqual(log, ['C', 'B', 'A']); // 逆序遍历，B 失败没挡住 A
  assert.equal(r.manualItems.length, 1);
  assert.equal(r.manualItems[0].kind, 'compensation_failed');
  assert.equal(r.manualItems[0].stepId, 'B');
  assert.match(r.manualItems[0].message, /补偿库连接失败/);
  const outcomes = Object.fromEntries(r.compensated.map((c) => [c.id, c.ok]));
  assert.deepEqual(outcomes, { C: true, B: false, A: true });
  assert.deepEqual(r.order.compensation, ['C', 'B', 'A']);
});

test('人工清单同时写入外部 ManualQueue，条目带稳定编号', async () => {
  const queue = createManualQueue({ now: () => 9 });
  const plan = [
    { id: 'a', run: async () => 1, compensate: async () => { throw new Error('补偿挂了'); } },
    { id: 'b', run: async () => 2, compensate: async () => {} },
    { id: 'boom', run: async () => { throw new Error('f'); } },
  ];
  const r = await runSaga(plan, { maxRetries: 0, sleep: noSleep, now: fixedNow, manualQueue: queue });
  assert.equal(r.status, 'needs_manual');
  assert.equal(queue.size, 1);
  assert.equal(queue.list()[0].kind, 'compensation_failed');
  assert.equal(queue.list()[0].stepId, 'a');
  assert.equal(r.manualItems[0].id, 'MAN-1');
});

// ---- 版本号补偿 ---------------------------------------------------------------------------

test('VersionedStore 正向版本递增，补偿按 receipt 版本校验', () => {
  const s = new VersionedStore({ k: { n: 1 } });
  assert.equal(s.get('k').version, 1);
  const r2 = s.mutate('k', (d) => ({ n: d.n + 1 }));
  assert.equal(r2.version, 2);
  assert.throws(() => s.compensate('k', { version: 1 }, (d) => d), VersionConflictError);
  const back = s.compensate('k', r2, (d) => ({ n: d.n - 1 }));
  assert.equal(back.version, 3);
  assert.equal(s.get('k').data.n, 1);
});

test('CAS expectedVersion 不符抛 VersionConflictError', () => {
  const s = new VersionedStore();
  s.mutate('k', () => ({ a: 1 }));
  assert.throws(
    () => s.mutate('k', (d) => d, { expectedVersion: 9 }),
    (err) => err.code === 'VERSION_CONFLICT',
  );
});

test('记录被后续步骤改过导致版本不符：版本化补偿拒绝盲补、转人工，其余补偿继续', async () => {
  const store = new VersionedStore();
  const log = [];
  const plan = [
    {
      id: 'createOrder', order: 1,
      run: async (ctx) => ctx.store.mutate('order:1', () => ({ status: 'created' })),
      compensate: async (ctx, receipt) => {
        log.push('createOrder');
        return ctx.store.compensate('order:1', receipt, () => null);
      },
    },
    {
      id: 'touchOrder', order: 2,
      run: async (ctx) => ctx.store.mutate('order:1', (d) => ({ ...d, touched: true })),
      compensate: async (ctx, receipt) => {
        log.push('touchOrder');
        return ctx.store.compensate('order:1', receipt, (d) => ({ ...d, touched: false }));
      },
    },
    {
      id: 'other', order: 3,
      run: async (ctx) => ctx.store.mutate('other:1', () => ({ ok: true })),
      compensate: async (ctx, receipt) => {
        log.push('other');
        return ctx.store.compensate('other:1', receipt, () => null);
      },
    },
    { id: 'boom', order: 4, run: async () => { throw new Error('x'); } },
  ];
  const r = await runSaga(plan, { maxRetries: 0, sleep: noSleep, now: fixedNow, store });

  assert.equal(r.status, 'needs_manual');
  assert.deepEqual(log, ['other', 'touchOrder', 'createOrder']);
  const conflict = r.manualItems.find((m) => m.kind === 'version_conflict');
  assert.ok(conflict);
  assert.equal(conflict.stepId, 'createOrder');
  assert.deepEqual(conflict.version, { expected: 1, actual: 3 });
  // 守卫生效：版本不符的删除没有执行，order:1 仍在；独立记录 other 正常补偿删除
  assert.equal(store.has('order:1'), true);
  assert.equal(store.versions()['order:1'], 3);
  assert.equal(store.has('other:1'), false);
});

// ---- 预检查与计划校验 ----------------------------------------------------------------------

test('预检查失败：不执行任何正向步骤，返回 precheck_failed', async () => {
  let created = 0;
  const plan = [
    { id: 'createOrder', order: 1, run: async () => { created += 1; } },
    {
      id: 'sendEmail', order: 2, compensable: false,
      precheck: async () => { throw new Error('收件人地址为空'); },
      run: async () => { throw new Error('预检查没过不应执行'); },
    },
  ];
  const r = await runSaga(plan, { now: fixedNow });
  assert.equal(r.status, 'precheck_failed');
  assert.equal(created, 0);
  assert.equal(r.executed.length, 0);
  assert.equal(r.precheckFailures[0].stepId, 'sendEmail');
  assert.match(r.precheckFailures[0].error.message, /收件人地址为空/);
});

test('预检查全部通过才进入正向执行', async () => {
  const r = await runSaga(
    [{ id: 'x', precheck: async () => {}, run: async () => 'ok' }],
    { now: fixedNow },
  );
  assert.equal(r.status, 'success');
});

test('计划形态非法时 createSaga 同步抛错', () => {
  assert.throws(() => createSaga(null), /plan 必须是/);
  assert.throws(() => createSaga([{ id: 'a' }]), /缺少 run/);
  assert.throws(
    () => createSaga([{ id: 'a', run: async () => {} }, { id: 'a', run: async () => {} }]),
    /步骤 id 重复/,
  );
  assert.throws(() => createSaga({ a: { run: 1 } }), /缺少 run/);
});

test('runSaga 遇到非法计划返回 rejected promise', async () => {
  await assert.rejects(() => runSaga('not-a-plan'), /plan 必须是/);
});

test('validatePlan 标出「不可补偿步骤在可补偿步骤之前且无预检查」', () => {
  const issues = validatePlan([
    { id: 'email', order: 1, compensable: false, run: async () => {} },
    { id: 'pay', order: 2, run: async () => {}, compensate: async () => {} },
  ]);
  assert.ok(issues.some((i) => i.code === 'non_compensatable_needs_tail_or_precheck' && i.stepId === 'email'));

  const safe = validatePlan([
    { id: 'email', order: 1, compensable: false, precheck: async () => {}, run: async () => {} },
    { id: 'pay', order: 2, run: async () => {}, compensate: async () => {} },
  ]);
  assert.equal(safe.some((i) => i.code === 'non_compensatable_needs_tail_or_precheck'), false);
});

test('chainLimitAction=reject 时超长补偿链在任何副作用前被拦下', async () => {
  let ran = 0;
  const plan = Array.from({ length: 20 }, (_, i) => ({
    id: `s${i}`, order: i + 1,
    run: async () => { ran += 1; },
    compensate: async () => {},
  }));
  const r = await runSaga(plan, { chainLimitAction: 'reject', sleep: noSleep, now: fixedNow });
  assert.equal(r.status, 'chain_too_long');
  assert.equal(ran, 0);
  assert.equal(r.assessment.recommendation, 'short_transaction_manual');
  assert.deepEqual(r.order.forward, plan.map((s) => s.id));
  assert.ok(r.warnings.some((w) => /短事务加人工/.test(w)));

  // 默认 warn 不拦截：链照常执行并成功，评估与告警仍在结果里
  const warned = await runSaga(plan, { sleep: noSleep, now: fixedNow });
  assert.equal(warned.status, 'success');
  assert.equal(ran, 20);
  assert.ok(warned.warnings.some((w) => /短事务加人工/.test(w)));
});

test('createSaga 绑定计划后可复用 run 并给出链评估', async () => {
  const saga = createSaga(
    [
      { id: 'a', order: 1, run: async () => 1, compensate: async () => {} },
      { id: 'b', order: 2, run: async () => 2, compensate: async () => {} },
      { id: 'c', order: 3, run: async () => { throw new Error('x'); } },
    ],
    { maxRetries: 0, sleep: noSleep, now: fixedNow },
  );
  assert.deepEqual(saga.order, ['a', 'b', 'c']);
  assert.equal(saga.assess().recommendation, 'compensation_chain');
  const r = await saga.run();
  assert.equal(r.status, 'compensated');
  assert.deepEqual(r.order.compensation, ['b', 'a']);
});
