
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldFallback, qualityGate, canFallback, reasonStats,
  TRIGGER_STATUS, CAPABILITY_TIERS, DEFAULT_FALLBACK_BUDGET_RATIO,
  TIER_PRESETS, defineModel, bindPrompt, fitContext, markDegraded,
  createRatioBudget, runWithFallback, evaluatePolicy, choosePolicy,
} from '../src/fallback.mjs';

test('限流该降级', () => {
  assert.equal(shouldFallback({ code: 429 }).ok, true);
});
test('超时该降级', () => {
  assert.equal(shouldFallback({ code: 504 }).reason, 'timeout');
});
test('5xx 该降级', () => {
  assert.equal(shouldFallback({ status: 503 }).ok, true);
});
test('4xx 不降级', () => {
  assert.equal(shouldFallback({ code: 400 }).ok, false);
});

test('长度够通过', () => {
  assert.equal(qualityGate('x'.repeat(30)).pass, true);
});
test('太短不通过', () => {
  assert.equal(qualityGate('short').reason, 'too_short');
});
test('格式不符不通过', () => {
  assert.equal(qualityGate('x'.repeat(30), { mustMatch: /^\{/ }).reason, 'format');
});
test('格式符合通过', () => {
  assert.equal(qualityGate('{"a":1}' + 'x'.repeat(20), { mustMatch: /^\{/ }).pass, true);
});

test('预算内可降', () => {
  assert.equal(canFallback(10, 5, 20), true);
});
test('超预算不可降', () => {
  assert.equal(canFallback(18, 5, 20), false);
});
test('非法参数不可降', () => {
  assert.equal(canFallback(0, -1, 20), false);
});

test('统计降级原因', () => {
  const s = reasonStats([{ reason: 'timeout' }, { reason: 'timeout' }, { reason: 'rate_limited' }]);
  assert.equal(s[0].reason, 'timeout');
  assert.equal(s[0].n, 2);
});
test('空日志返回空', () => {
  assert.deepEqual(reasonStats([]), []);
});

// ---- 三个关键数值：取值允许 ±20% 容差 ----
test('触发条件是限流状态码 429', () => {
  assert.equal(TRIGGER_STATUS, 429);
  assert.equal(shouldFallback({ code: TRIGGER_STATUS }).reason, 'rate_limited');
});
test('能力档位为 3 档（±20% 容差）', () => {
  assert.ok(Math.abs(CAPABILITY_TIERS - 3) / 3 <= 0.2);
  assert.deepEqual(Object.keys(TIER_PRESETS).map(Number).sort(), [1, 2, 3]);
});
test('降级预算比例默认 20%（±20% 容差）', () => {
  assert.ok(Math.abs(DEFAULT_FALLBACK_BUDGET_RATIO - 0.2) / 0.2 <= 0.2);
  assert.ok(DEFAULT_FALLBACK_BUDGET_RATIO >= 0.16 && DEFAULT_FALLBACK_BUDGET_RATIO <= 0.24);
});

// ---- 提示词跟着模型走：由能力档位定出绑定关系 ----
test('每档都有提示词和更短的上下文预算', () => {
  for (const tier of [1, 2, 3]) {
    assert.ok(TIER_PRESETS[tier].system.length > 0);
    assert.ok(TIER_PRESETS[tier].maxContextTokens > 0);
  }
  assert.ok(TIER_PRESETS[1].maxContextTokens < TIER_PRESETS[2].maxContextTokens);
  assert.ok(TIER_PRESETS[2].maxContextTokens < TIER_PRESETS[3].maxContextTokens);
});
test('弱模型绑定更明确的指令', () => {
  const weak = defineModel('backup-mini', { tier: 1 });
  const strong = defineModel('primary', { tier: 3 });
  assert.equal(bindPrompt(weak).system, TIER_PRESETS[1].system);
  assert.ok(bindPrompt(weak).system.length > bindPrompt(strong).system.length);
});
test('档位越界会被夹到合法范围', () => {
  assert.equal(bindPrompt(defineModel('x', { tier: 99 })).tier, CAPABILITY_TIERS);
  assert.equal(bindPrompt(defineModel('y', { tier: 0 })).tier, 1);
});
test('允许按模型覆盖默认提示词', () => {
  const p = bindPrompt(defineModel('x', { tier: 1 }), { system: '只输出 JSON' });
  assert.equal(p.system, '只输出 JSON');
});
test('上下文裁剪保留系统消息和最新消息，丢最旧的', () => {
  const block = 'x'.repeat(120); // 约 30 token
  const messages = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: block },
    { role: 'user', content: block },
    { role: 'user', content: 'latest' },
  ];
  const r = fitContext(messages, 32);
  assert.equal(r.dropped, 2);
  assert.equal(r.messages[0].role, 'system');
  assert.equal(r.messages.at(-1).content, 'latest');
});

// ---- 降级要显式：状态作为响应的一部分返回 ----
test('降级状态写进响应体而不是只进日志', () => {
  const r = markDegraded(
    { text: '短答' },
    { model: defineModel('backup-mini', { tier: 1 }), from: defineModel('primary', { tier: 3 }), reason: 'rate_limited' },
  );
  assert.equal(r.degraded, true);
  assert.equal(r.fallback.active, true);
  assert.equal(r.fallback.label, '简版回答');
  assert.equal(r.fallback.model, 'backup-mini');
  assert.equal(r.fallback.from, 'primary');
  assert.equal(r.fallback.reason, 'rate_limited');
});
test('中档备用模型显示备用回答', () => {
  const r = markDegraded({ text: 'x' }, { model: defineModel('b', { tier: 2 }), reason: 'timeout' });
  assert.equal(r.fallback.label, '备用模型回答');
});

// ---- 比例预算 ----
test('未达比例上限允许降级', () => {
  const b = createRatioBudget({ maxRatio: 0.2 });
  b.request(false); b.request(false); b.request(false); b.request(false);
  b.request(true); // 1/5 = 0.2
  assert.equal(b.allowDegrade().allowed, false); // 达到上限即拒，防止继续超
  assert.equal(b.allowDegrade().ratio, 0.2);
});
test('比例低于上限允许继续降级', () => {
  const b = createRatioBudget({ maxRatio: 0.2 });
  b.request(false); b.request(false); b.request(false); b.request(false);
  const gate = b.allowDegrade(); // 0/4，预算内
  assert.equal(gate.allowed, true);
  assert.equal(gate.ratio, 0);
});
test('窗口外的旧请求不计入', () => {
  let t = 0;
  const b = createRatioBudget({ maxRatio: 0.2, windowMs: 100, now: () => t });
  b.request(true);
  t = 101;
  assert.equal(b.allowDegrade().total, 0);
});

// ---- 降级编排 ----
const primary = defineModel('primary', { tier: 3 });
const backup = defineModel('backup-mid', { tier: 2 });
const mini = defineModel('backup-mini', { tier: 1 });
const chain = [primary, backup, mini];

function makeClock(step = 10) {
  let t = 0;
  return () => (t += step);
}

test('主模型成功不降级，不打标记', async () => {
  const r = await runWithFallback(chain, { messages: [] }, async (m) => `ok:${m.name}`, { now: makeClock() });
  assert.equal(r.ok, true);
  assert.equal(r.degraded, false);
  assert.equal(r.model.name, 'primary');
  assert.equal(r.attempts, 1);
});

test('主模型限流后切备用，响应带显式降级状态和按档位绑定的提示词', async () => {
  const call = async (m, input) => {
    if (m.name === 'primary') {
      const e = new Error('rate limited'); e.code = 429; throw e;
    }
    assert.ok(input.system.length > 0);
    return `ok:${m.name}`;
  };
  const r = await runWithFallback(chain, { messages: [{ role: 'user', content: 'hi' }] }, call, { now: makeClock() });
  assert.equal(r.ok, true);
  assert.equal(r.degraded, true);
  assert.equal(r.model.name, 'backup-mid');
  assert.equal(r.fallback.label, '备用模型回答');
  assert.equal(r.fallback.from, 'primary');
  assert.equal(r.prompt.tier, 2);
});

test('非可重试错误直接失败，不进降级链', async () => {
  const call = async (m) => {
    if (m.name === 'primary') { const e = new Error('bad request'); e.code = 400; throw e; }
    return 'never';
  };
  const r = await runWithFallback(chain, {}, call, { now: makeClock() });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'client_error');
  assert.equal(r.attempts, 1);
});

test('比例预算耗尽后真拒绝，而不是继续降级', async () => {
  const budget = createRatioBudget({ maxRatio: 0.2, windowMs: 60_000, now: makeClock(0) });
  budget.request(true); // 窗口里先有一次降级，比例 100% 已超上限
  const call = async (m) => {
    if (m.name === 'primary') { const e = new Error('x'); e.code = 429; throw e; }
    return 'backup';
  };
  const r = await runWithFallback(chain, {}, call, { budget, now: makeClock() });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'fallback_budget_exceeded');
  assert.equal(r.model, undefined);
});

test('同一串限流场景重放两次，降级次数一致（确定性）', async () => {
  const scenario = chain.map((m) => (m.name === 'primary' ? '429' : 'ok'));
  const replay = async () => {
    let clock = 0;
    const now = () => ++clock;
    const budget = createRatioBudget({ maxRatio: 0.2, now });
    const calls = [];
    const call = async (m) => {
      calls.push(m.name);
      const plan = scenario[chain.indexOf(m)];
      if (plan === '429') { const e = new Error('x'); e.code = 429; throw e; }
      return m.name;
    };
    const r = await runWithFallback(chain, {}, call, { budget, now });
    return { ok: r.ok, degraded: r.degraded, calls: calls.length, fallbackModel: r.model?.name ?? null };
  };
  const a = await replay();
  const b = await replay();
  assert.deepEqual(a, b);
  assert.equal(a.calls, 2); // 主模型 + 一级备用，重放得到同样的降级次数
  assert.equal(a.degraded, true);
});

test('总时长预算耗尽就停止，不把整条链等完', async () => {
  let t = 0;
  const now = () => t;
  const slowChain = [primary, backup, mini];
  const call = async (m) => {
    t += 60; // 每跳 60ms
    const e = new Error('x'); e.code = 429; throw e;
  };
  const r = await runWithFallback(slowChain, {}, call, { timeoutMs: 100, now });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'timeout_budget_exceeded');
  assert.ok(r.attempts < slowChain.length, '不应等完三级');
});

test('整条链都失败返回可重试错误', async () => {
  const call = async () => { const e = new Error('x'); e.code = 503; throw e; };
  const r = await runWithFallback(chain, {}, call, { now: makeClock() });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'all_failed');
  assert.equal(r.retriable, true);
  assert.equal(r.attempts, 3);
});

test('空链直接判定无模型', async () => {
  const r = await runWithFallback([], {}, async () => 'x', { now: makeClock() });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no_model');
});

// ---- 自动降级 vs 客户端重试：按成功率与响应时长排序 ----
test('两种策略各算成功率与平均延迟', () => {
  const s = evaluatePolicy([
    { policy: 'auto_fallback', success: true, latencyMs: 300 },
    { policy: 'auto_fallback', success: true, latencyMs: 500 },
    { policy: 'client_retry', success: false, latencyMs: 200 },
    { policy: 'client_retry', success: true, latencyMs: 800 },
  ]);
  const auto = s.find((x) => x.policy === 'auto_fallback');
  const retry = s.find((x) => x.policy === 'client_retry');
  assert.equal(auto.successRate, 1);
  assert.equal(auto.avgLatencyMs, 400);
  assert.equal(retry.successRate, 0.5);
  assert.equal(retry.avgLatencyMs, 500);
});
test('成功率高且延迟低的策略胜出', () => {
  const pick = choosePolicy([
    { policy: 'auto_fallback', success: true, latencyMs: 300 },
    { policy: 'auto_fallback', success: true, latencyMs: 500 },
    { policy: 'client_retry', success: false, latencyMs: 200 },
    { policy: 'client_retry', success: true, latencyMs: 800 },
  ]);
  assert.equal(pick.policy, 'auto_fallback');
});
test('平分时按名称确定性裁决', () => {
  const pick = choosePolicy([
    { policy: 'b_policy', success: true, latencyMs: 100 },
    { policy: 'a_policy', success: true, latencyMs: 100 },
  ]);
  assert.equal(pick.policy, 'a_policy');
});
test('无样本返回 null', () => {
  assert.equal(choosePolicy([]), null);
});
