
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decompose,
  fitPreprocess,
  predictPreprocess,
  unitsOf,
  selectContext,
  truncateToUnits,
  forwardPolicy,
  simulateGateway,
  detectStream,
  gatewayTradeoff,
  latencySettings,
  budgetForPreprocess,
  compareDelivery,
  ttftSLO,
  planRequest,
  withinTolerance,
  checkConclusions,
  replay,
  sameReplay,
} from '../src/ttft.mjs';

// ---------- 1. 拆解 ----------
test('首字延迟 = 排队 + 预处理 + 首块传输', () => {
  const d = decompose({ queueMs: 500, preprocessMs: 2000, transitMs: 1500, genMs: 2000 });
  assert.equal(d.ttftMs, 4000);
  assert.equal(d.totalMs, 6000);
});

test('四秒在等、两秒在出，等待占比 = 2/3', () => {
  const d = decompose({ queueMs: 500, preprocessMs: 2000, transitMs: 1500, genMs: 2000 });
  assert.ok(Math.abs(d.waitShare - 4000 / 6000) < 1e-9);
});

test('总时长不长也可能等待感强：比的是首字延迟，不是总时长', () => {
  const long = decompose({ queueMs: 0, preprocessMs: 1000, transitMs: 1000, genMs: 8000 }); // 10s 总，2s 等
  const short = decompose({ queueMs: 0, preprocessMs: 4000, transitMs: 0, genMs: 2000 }); // 6s 总，4s 等
  assert.ok(long.ttftMs < short.ttftMs);
  assert.ok(long.totalMs > short.totalMs);
});

test('哪段最长就报哪段', () => {
  assert.equal(decompose({ queueMs: 100, preprocessMs: 3000, transitMs: 0, genMs: 100 }).dominant, 'preprocess');
  assert.equal(decompose({ queueMs: 4000, preprocessMs: 100, transitMs: 0, genMs: 100 }).dominant, 'queue');
  assert.equal(decompose({ queueMs: 0, preprocessMs: 100, transitMs: 3000, genMs: 100 }).dominant, 'transit');
});

test('全为零时没有主导段', () => {
  assert.equal(decompose({}).dominant, 'none');
});

test('负值被夹到零，不会出现负延迟', () => {
  const d = decompose({ queueMs: -500, preprocessMs: 100 });
  assert.equal(d.ttftMs, 100);
  assert.equal(d.parts[0].ms, 0);
});

test('NaN 等非法值按 0 处理，不污染整条拆解', () => {
  const d = decompose({ queueMs: NaN, preprocessMs: undefined, transitMs: 'x', genMs: 100 });
  assert.equal(d.ttftMs, 0);
  assert.equal(d.totalMs, 100);
  assert.equal(d.dominant, 'none');
});

// ---------- 2. 预处理随输入线性增长 ----------
test('两点反解出固定开销与每 token 成本', () => {
  const m = fitPreprocess([{ tokens: 1000, ms: 800 }, { tokens: 3000, ms: 1600 }]);
  assert.ok(m);
  assert.equal(m.perTokenMs, 0.4);
  assert.ok(Math.abs(m.baseMs - 400) < 1e-9);
});

test('预测输入越长预处理越久', () => {
  const m = fitPreprocess([{ tokens: 1000, ms: 800 }, { tokens: 3000, ms: 1600 }]);
  assert.equal(predictPreprocess(m, 3000), 1600);
  assert.equal(predictPreprocess(m, 0), 400);
});

test('输入压到 800 以内，预处理从两秒降到一秒以内', () => {
  const m = fitPreprocess([{ tokens: 1000, ms: 800 }, { tokens: 3000, ms: 1600 }]);
  const big = predictPreprocess(m, 3200);
  const small = predictPreprocess(m, 800);
  assert.ok(big >= 1600);
  assert.ok(small < 1000);
  assert.ok(small / big < 0.6); // 线性项随长度同比例下降
});

test('系数不随测量点顺序变化', () => {
  const a = fitPreprocess([{ tokens: 3000, ms: 1600 }, { tokens: 1000, ms: 800 }]);
  const b = fitPreprocess([{ tokens: 1000, ms: 800 }, { tokens: 3000, ms: 1600 }]);
  assert.deepEqual(a, b);
});

test('单点或无点无法反解，返回 null', () => {
  assert.equal(fitPreprocess([{ tokens: 1000, ms: 800 }]), null);
  assert.equal(fitPreprocess([]), null);
  assert.equal(fitPreprocess([{ tokens: 1000, ms: 800 }, { tokens: 1000, ms: 900 }]), null);
});

test('非法预测输入返回 null', () => {
  assert.equal(predictPreprocess(null, 100), null);
  assert.equal(predictPreprocess({ baseMs: 10, perTokenMs: 0.5 }, -1), null);
});

// ---------- 3. 上下文预算与选段 ----------
const doc = [
  '退款条款：七天内无理由退款。',
  '配送说明：全国包邮，偏远地区除外。',
  '质保条款：非人为损坏保修一年。',
  '发票说明：支持开具增值税发票。',
];

test('汉字一个单位、其他字符零点二五', () => {
  // 'abc' -> 3*0.25 = 0.75
  assert.equal(unitsOf('abc'), 0.75);
  assert.equal(unitsOf('合同'), 2);
});

test('无查询时按原序选到预算为止', () => {
  const r = selectContext(doc.map((text) => ({ text })), { budget: 28 });
  // 无查询所有段同分，按原序填充
  assert.deepEqual(r.blocks.map((b) => b.i), [0, 1]);
  assert.ok(r.used <= 28);
});

test('只传命中片段：相关段优先入选', () => {
  const r = selectContext(doc.map((text) => ({ text })), { budget: 30, query: '退款 质保' });
  assert.ok(r.blocks.some((b) => b.text.includes('退款')));
  assert.ok(r.blocks.some((b) => b.text.includes('质保')));
  assert.ok(r.used <= 30);
});

test('整份文档超预算时被裁剪到目标以内', () => {
  const r = selectContext(doc.map((text) => ({ text })), { budget: 8 });
  assert.ok(r.used <= 8);
  assert.ok(r.dropped >= 1);
  assert.equal(r.over, false);
});

test('零预算不传任何段，而不是退化成全传', () => {
  const r = selectContext(doc.map((text) => ({ text })), { budget: 0 });
  assert.equal(r.blocks.length, 0);
  assert.equal(r.used, 0);
  assert.equal(r.dropped, 4);
});

test('同查询两次选段结果完全一致', () => {
  const a = selectContext(doc.map((text) => ({ text })), { budget: 12, query: '退款' });
  const b = selectContext(doc.map((text) => ({ text })), { budget: 12, query: '退款' });
  assert.deepEqual(a.blocks.map((x) => x.i), b.blocks.map((x) => x.i));
});

test('可显式给每段 token 数', () => {
  const r = selectContext([{ text: 'a', tokens: 5 }, { text: 'b', tokens: 5 }], { budget: 5 });
  assert.equal(r.blocks.length, 1);
});

test('最高分的那段整段放不下时按预算截断，而不是一段都不传', () => {
  const r = selectContext([{ text: '甲'.repeat(1000) }], { budget: 800 });
  assert.equal(r.blocks.length, 1);
  assert.equal(r.blocks[0].truncated, true);
  assert.equal(r.blocks[0].text.length, 800);
  assert.ok(r.used <= 800);
});

test('截断按单位算，汉字一个、英文四个字符一格', () => {
  assert.equal(truncateToUnits('甲乙丙', 2).length, 2);
  assert.equal(truncateToUnits('abcdefgh', 1), 'abcd'); // 8 字符 = 2 单位，取一半
  assert.equal(truncateToUnits('abc', 0), '');
});

test('显式 token 数的段不做字符截断', () => {
  const r = selectContext([{ text: 'abcdefghij', tokens: 500 }], { budget: 400 });
  assert.equal(r.blocks.length, 0);
  assert.equal(r.used, 0);
});

// ---------- 4. 网关缓冲 ----------
test('自适应模式：流式小块立即转发', () => {
  assert.deepEqual(forwardPolicy({ isStream: true, bytes: 64, mode: 'adaptive' }),
    { flush: true, reason: 'stream_small' });
});

test('自适应模式：攒够缓冲大小也一样转发', () => {
  assert.equal(forwardPolicy({ isStream: true, bytes: 5000, bufferSize: 4096 }).reason, 'large_chunk');
});

test('非流式响应攒包是合理的，不强制转发', () => {
  assert.equal(forwardPolicy({ isStream: false, bytes: 64 }).flush, false);
});

test('老默认的缓冲模式把小块扣住', () => {
  const p = forwardPolicy({ isStream: true, bytes: 64, mode: 'buffer' });
  assert.equal(p.flush, false);
  assert.equal(p.reason, 'buffered');
});

test('缓冲关掉：任何非零块立即转发', () => {
  assert.equal(forwardPolicy({ isStream: true, bytes: 64, mode: 'off' }).flush, true);
  assert.equal(forwardPolicy({ isStream: false, bytes: 64, mode: 'off' }).reason, 'buffer_off');
});

test('超时保险：再久也要冲刷，不能无限等', () => {
  assert.equal(forwardPolicy({ isStream: true, bytes: 64, mode: 'buffer', forceFlush: true }).reason, 'timeout');
});

test('非法字节数不转发', () => {
  assert.equal(forwardPolicy({ isStream: true, bytes: -1 }).flush, false);
  assert.equal(forwardPolicy({ isStream: true, bytes: NaN }).reason, 'invalid');
});

test('缓冲模式下首块被扣住，首字大幅推迟', () => {
  // 服务端每秒 5 块、每块 50 字节，网关攒够 4096 才发
  const arrivals = Array.from({ length: 20 }, (_, i) => [i * 200, 50]);
  const buffered = simulateGateway(arrivals, { isStream: true, mode: 'buffer', bufferSize: 4096 });
  const adaptive = simulateGateway(arrivals, { isStream: true, mode: 'adaptive', bufferSize: 4096 });
  assert.equal(adaptive.firstByteMs, 0); // 第一块立即到达
  assert.ok(buffered.firstByteMs > adaptive.firstByteMs); // 老默认明显更慢
});

test('自适应模式下首块等于第一块到达时间', () => {
  const r = simulateGateway([[300, 40], [600, 40]], { isStream: true });
  assert.equal(r.firstByteMs, 300);
});

test('空到达序列没有首块', () => {
  assert.equal(simulateGateway([], {}).firstByteMs, null);
});

test('结束时残余数据必须发出，否则尾部永远到不了', () => {
  const r = simulateGateway([[0, 10], [100, 10]], { isStream: false });
  assert.equal(r.deliveries.length, 1);
  assert.equal(r.deliveries[0].bytes, 20);
  assert.equal(r.deliveries[0].reason, 'end');
});

test('久无新块时按超时冲刷，而不是一直等到下个到达点', () => {
  const r = simulateGateway([[0, 10], [5000, 10]], { isStream: true, mode: 'buffer', flushMs: 3000 });
  // 首块在 3000ms 超时冲刷，而不是 5000ms
  assert.equal(r.firstByteMs, 3000);
  assert.ok(r.flushed >= 1);
});

test('零字节心跳也算时间推进，能触发超时冲刷', () => {
  // 只有一条 10 字节和一条零字节心跳，没有第三个数据块
  const r = simulateGateway([[0, 10], [4000, 0]], { isStream: true, mode: 'buffer', flushMs: 3000 });
  assert.equal(r.firstByteMs, 3000);
  assert.equal(r.flushed, 1);
});

test('网关模拟没有随机性，两次完全相同', () => {
  const arrivals = Array.from({ length: 10 }, (_, i) => [i * 150, 30 + i]);
  assert.deepEqual(simulateGateway(arrivals, { mode: 'buffer' }), simulateGateway(arrivals, { mode: 'buffer' }));
});

// ---------- 3b. 判据在响应头上 ----------
test('声明了 text/event-stream 才判为流式', () => {
  assert.equal(detectStream({ 'content-type': 'text/event-stream' }).stream, true);
  assert.equal(detectStream({ 'content-type': 'application/x-ndjson' }).stream, true);
});

test('普通 JSON 响应不是流式，不该小块直发', () => {
  assert.equal(detectStream({ 'content-type': 'application/json' }).stream, false);
  assert.equal(detectStream(undefined).stream, false);
});

test('头部名大小写不敏感，也支持 Headers 接口', () => {
  const headers = { get: (name) => (name.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null) };
  assert.equal(detectStream(headers).stream, true);
  assert.equal(detectStream({ 'Content-Type': 'Text/Event-Stream' }).stream, true);
});

test('自适应用更多转发换更早的首块', () => {
  // 每秒 5 块、每块 50 字节；缓冲模式攒够 4096 要很久
  const arrivals = Array.from({ length: 30 }, (_, i) => [i * 200, 50]);
  const t = gatewayTradeoff(arrivals);
  assert.ok(t.adaptive.firstByteMs < t.buffered.firstByteMs);
  assert.ok(t.extraForwards > 0);
  assert.ok(t.firstByteGainMs > 0);
});

test('非流式时两种模式转发次数相同，省不出首字', () => {
  const arrivals = Array.from({ length: 30 }, (_, i) => [i * 200, 50]);
  const t = gatewayTradeoff(arrivals, { isStream: false });
  assert.equal(t.extraForwards, 0);
  assert.equal(t.firstByteGainMs, 0);
});

// ---------- 3c. 三个数：预算、网关策略、上界 ----------
test('预算可由预处理容忍值反解', () => {
  const m = fitPreprocess([{ tokens: 1000, ms: 800 }, { tokens: 3000, ms: 1600 }]);
  // 预算 1000ms：固定 400 + 0.4/token，留 600 -> 1500 token
  assert.equal(budgetForPreprocess(m, { maxPreprocessMs: 1000 }), 1500);
});

test('容忍值低于固定开销时预算为零，不给负数', () => {
  const m = fitPreprocess([{ tokens: 1000, ms: 800 }, { tokens: 3000, ms: 1600 }]);
  assert.equal(budgetForPreprocess(m, { maxPreprocessMs: 300 }), 0);
  assert.equal(budgetForPreprocess(null), null);
});

test('三个数的默认值都可解释', () => {
  const s = latencySettings({ headers: { 'content-type': 'text/event-stream' } });
  assert.equal(s.contextBudget, 800);
  assert.equal(s.gatewayMode, 'adaptive');
  assert.equal(s.ttftBoundMs, 1000);
  assert.equal(s.stream, true);
  assert.ok(s.contextBudgetReason.length > 0);
  assert.ok(s.gatewayReason.length > 0);
  assert.ok(s.ttftBoundReason.length > 0);
});

test('响应头没声明流式时网关策略退为缓冲', () => {
  const s = latencySettings({ headers: { 'content-type': 'application/json' } });
  assert.equal(s.gatewayMode, 'buffer');
  assert.equal(s.stream, false);
});

test('计划默认按显式 isStream 走，其次才是响应头', () => {
  const blocks = [{ text: '退款' }];
  const byHeader = planRequest({ blocks, contextBudget: 10, headers: { 'content-type': 'application/json' } });
  assert.equal(byHeader.stream, false);
  assert.equal(byHeader.parts.find((p) => p.name === 'transit').ms, 3000);
  const forced = planRequest({ blocks, contextBudget: 10, headers: { 'content-type': 'application/json' }, isStream: true });
  assert.equal(forced.stream, true);
  assert.equal(forced.parts.find((p) => p.name === 'transit').ms, 0);
});

// ---------- 5. 流式 vs 轮询 ----------
test('流式首字更早，但实现复杂度更高', () => {
  const c = compareDelivery({ ttftMs: 300, pollIntervalMs: 800 });
  const stream = c.options.find((o) => o.kind === 'stream');
  const poll = c.options.find((o) => o.kind === 'poll');
  assert.equal(stream.firstVisibleMs, 300);
  assert.equal(poll.firstVisibleMs, 1100);
  assert.ok(stream.complexity > poll.complexity);
});

test('首字很短时流式胜出', () => {
  const c = compareDelivery({ ttftMs: 300, pollIntervalMs: 800, latencyWeight: 0.6 });
  assert.equal(c.choice.kind, 'stream');
});

test('复杂度权重主导时轮询胜出', () => {
  // 延迟权重只有 0.1：流式 0.1*0.3 + 0.9*1 = 0.93；轮询 0.1*1.1 + 0.9*(1/3) ≈ 0.41
  const c = compareDelivery({ ttftMs: 300, pollIntervalMs: 800, latencyWeight: 0.1 });
  assert.equal(c.choice.kind, 'poll');
});

test('复杂度权重拉满时选简单的轮询', () => {
  const c = compareDelivery({ ttftMs: 100, pollIntervalMs: 100, latencyWeight: 0 });
  assert.equal(c.choice.kind, 'poll');
});

test('延迟权重拉满时选首字更早的流式', () => {
  const c = compareDelivery({ ttftMs: 100, pollIntervalMs: 100, latencyWeight: 1 });
  assert.equal(c.choice.kind, 'stream');
});

test('权重被夹到 [0,1]', () => {
  const c = compareDelivery({ ttftMs: 100, latencyWeight: 5 });
  assert.equal(c.choice.kind, 'stream');
});

// ---------- 6. 首字上界 ----------
test('九成五达标才算 SLO 通过', () => {
  const ok = ttftSLO([500, 600, 700, 800, 900, 1200], { sloMs: 1000 });
  // 6 个样本，5 个达标 -> 5/6 ≈ 0.83，不达标
  assert.equal(ok.ok, false);
  // 20 个样本里 19 个达标 -> 0.95，刚好过线
  const pass = ttftSLO([...Array.from({ length: 19 }, (_, i) => 100 + i * 40), 5000], { sloMs: 1000 });
  assert.equal(pass.ok, true);
});

test('平均值会被极端慢请求拉高，P95 更稳', () => {
  const r = ttftSLO([100, 100, 100, 100, 9000], { sloMs: 500 });
  assert.equal(r.p95, 9000);
  assert.ok(r.avg > 1000);
  assert.equal(r.ok, false);
});

test('空样本不达标', () => {
  assert.equal(ttftSLO([], { sloMs: 1000 }).ok, false);
  assert.equal(ttftSLO([], { sloMs: 1000 }).p95, null);
});

test('非法样本被忽略', () => {
  assert.equal(ttftSLO([100, -5, NaN, 200], { sloMs: 500 }).rate, 1);
});

// ---------- 7. 三个数合成一次计划 ----------
test('计划把预算、预处理、网关串起来', () => {
  const m = fitPreprocess([{ tokens: 1000, ms: 800 }, { tokens: 3000, ms: 1600 }]);
  const plan = planRequest({
    queueMs: 200,
    blocks: [{ text: '退款条款：七天内无理由退款。' }, { text: '配送说明：全国包邮，偏远地区除外。' }],
    query: '退款',
    contextBudget: 20,
    genMs: 2000,
    model: m,
  });
  assert.ok(plan.context.used <= 20);
  // 选段后预处理跟着缩短
  assert.ok(plan.parts.find((p) => p.name === 'preprocess').ms < 1000);
  assert.equal(plan.ttftMs, plan.parts.reduce((a, p) => a + p.ms, 0));
});

test('缓冲模式下传输段吃掉三秒，首字明显变长', () => {
  const base = { blocks: [{ text: '退款' }], contextBudget: 10 };
  const adaptive = planRequest({ ...base, mode: 'adaptive' });
  const buffered = planRequest({ ...base, mode: 'buffer' });
  assert.equal(adaptive.parts.find((p) => p.name === 'transit').ms, 0);
  assert.equal(buffered.parts.find((p) => p.name === 'transit').ms, 3000);
});

test('只优化模型侧而不动网关，首字从四秒降到两秒，但仍然是「等很久」', () => {
  // 模型：3200 token 时预处理 3s，800 token 时 0.9s
  const m = fitPreprocess([{ tokens: 1200, ms: 1250 }, { tokens: 3200, ms: 3000 }]);
  // 整份文档 3200 token，切成 8 段每段 400 token
  const docBlocks = Array.from({ length: 8 }, () => ({ text: '甲'.repeat(400) }));
  const query = '条款';
  // 网关仍是老默认：攒包一秒钟才转发，传输段固定 1s
  const common = { blocks: docBlocks, query, model: m, mode: 'buffer', flushMs: 1000, genMs: 2000 };
  const before = planRequest({ ...common, contextBudget: 4000 });
  const modelOnly = planRequest({ ...common, contextBudget: 800 });
  // 首字从约 4s 降到约 2s（只动了预处理这一段）
  assert.ok(Math.abs(before.ttftMs - 4000) / 4000 <= 0.2);
  assert.ok(Math.abs(modelOnly.ttftMs - 2000) / 2000 <= 0.2);
  assert.ok(modelOnly.ttftMs < before.ttftMs);
  assert.ok(modelOnly.context.used <= 800);
  // 但传输段仍被网关扣住，首字仍含 1s，用户体感仍是「等很久然后一次性出字」
  assert.equal(modelOnly.parts.find((p) => p.name === 'transit').ms, 1000);
  assert.ok(modelOnly.ttftMs > 1000);
});

// ---------- 8. 两成误差核对 ----------
test('两成以内算一致', () => {
  assert.equal(withinTolerance(4400, 4000, 0.2), true);
  assert.equal(withinTolerance(4900, 4000, 0.2), false);
});

test('三个结论全在误差内才整体通过', () => {
  const r = checkConclusions([
    { name: '上下文预算', predicted: 760, actual: 800 },
    { name: '网关策略', predicted: 3000, actual: 3000 },
    { name: '首字上界', predicted: 950, actual: 1000 },
  ]);
  assert.equal(r.ok, true);
  assert.equal(r.conclusions.length, 3);
});

test('有一个结论偏出两成，整体不通过', () => {
  const r = checkConclusions([
    { name: '上下文预算', predicted: 760, actual: 800 },
    { name: '首字上界', predicted: 1300, actual: 1000 },
  ]);
  assert.equal(r.ok, false);
  assert.equal(r.conclusions.find((c) => c.name === '首字上界').ok, false);
});

test('空结论集不算通过', () => {
  assert.equal(checkConclusions([]).ok, false);
});

// ---------- 9. 重放一致性 ----------
const session = {
  model: fitPreprocess([{ tokens: 1000, ms: 800 }, { tokens: 3000, ms: 1600 }]),
  blocks: [{ text: '退款条款：七天内无理由退款。' }, { text: '配送说明：全国包邮，偏远地区除外。' }],
  query: '退款',
  steps: [
    { queueMs: 200, genMs: 1500, contextBudget: 30 },
    { queueMs: 800, genMs: 2000, contextBudget: 15 },
    { queueMs: 4000, genMs: 2500, contextBudget: 15 },
  ],
};

test('同一段对话重放两次，分布完全相同', () => {
  const a = replay(session);
  const b = replay(session);
  assert.deepEqual(a, b);
  assert.equal(sameReplay(a, b), true);
});

test('每一步的首字延迟可复现，且分布有 min/max/median', () => {
  const r = replay(session);
  assert.equal(r.steps.length, 3);
  assert.equal(r.distribution.n, 3);
  assert.equal(r.distribution.min, Math.min(...r.distribution.ttfts));
  assert.equal(r.distribution.max, Math.max(...r.distribution.ttfts));
  assert.ok(r.distribution.median !== null);
});

test('重放第三次仍然一致，不会因调用次数漂移', () => {
  const first = replay(session);
  replay(session);
  assert.equal(sameReplay(first, replay(session)), true);
});

test('输入变化才应该改变分布', () => {
  const a = replay(session);
  const b = replay({ ...session, steps: session.steps.map((s, i) => (i === 0 ? { ...s, queueMs: 1200 } : s)) });
  assert.equal(sameReplay(a, b), false);
});

test('两次返回 null 或不同长度不算一致', () => {
  assert.equal(sameReplay(null, null), false);
  assert.equal(sameReplay(replay({ steps: [] }), replay(session)), false);
});

test('只有中间样本漂移、min/max/median 相同，仍判不一致', () => {
  // 五个样本，min=100、max=300、median=200，只有第二样本不同
  const mk = (second) => ({
    steps: [],
    distribution: { n: 5, min: 100, max: 300, median: 200, ttfts: [100, second, 200, 250, 300] },
  });
  assert.equal(sameReplay(mk(150), mk(160)), false);
  assert.equal(sameReplay(mk(150), mk(150)), true);
});
