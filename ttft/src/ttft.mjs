
// 首字延迟：拆解与预算、模型侧预处理、网关缓冲、上下文选段、两种返回方式对照
// 一次线上投诉：首字前转圈四秒、出字后两秒就完——总时长六秒不算长，等待感却很强。
// 四秒的构成：排队 + 预处理 + 首块到客户端。前两项查模型侧，第三项查网关。
// 三个可调数：上下文预算、网关缓冲策略、首字延迟上界。

// ---------- 1. 拆解：首字延迟 = 排队 + 预处理 + 首块到客户端 ----------
// 总时长 = 首字延迟 + 生成时长；等待感由首字延迟独占，与总时长无关。
// 所以「总耗时 6s 不长但很难受」不矛盾：4s 全在等，2s 在出。
export function decompose({ queueMs = 0, preprocessMs = 0, transitMs = 0, genMs = 0 } = {}) {
  // 非法值按 0 处理：NaN 会污染整条拆解，宁可丢一个坏输入也不让下游全是 NaN
  const ms = (v) => (Number.isFinite(v) ? Math.max(0, v) : 0);
  const parts = [
    { name: 'queue', ms: ms(queueMs) },
    { name: 'preprocess', ms: ms(preprocessMs) },
    { name: 'transit', ms: ms(transitMs) },
  ];
  const ttftMs = parts.reduce((a, p) => a + p.ms, 0);
  const generationMs = ms(genMs);
  const totalMs = ttftMs + generationMs;
  // 谁占首字延迟最多，就先优化谁；同长按固定顺序，保证重放结果一致
  let dominant = 'none';
  let max = 0;
  for (const p of parts) {
    if (p.ms > max) { max = p.ms; dominant = p.name; }
  }
  return {
    parts,
    ttftMs,
    genMs: generationMs,
    totalMs,
    dominant,
    waitShare: totalMs ? ttftMs / totalMs : 0, // 等待时长占整个响应的比例
  };
}

// 把模型侧的一次实测拆成「已知底噪 + 随输入线性增长的部分」。
// 预处理耗时 = 固定开销 + 每 token 成本 * 输入 token 数；两点即可反解。
export function fitPreprocess(measurements) {
  const pts = (measurements ?? []).filter((m) => Number.isFinite(m?.tokens) && Number.isFinite(m?.ms) && m.tokens >= 0 && m.ms >= 0);
  if (pts.length < 2) return null;
  let a = pts[0], b = pts[1];
  if (a.tokens === b.tokens) return null;
  // 固定先短后长，反解出的系数才稳定，不依赖输入顺序
  if (a.tokens > b.tokens) [a, b] = [b, a];
  const perTokenMs = (b.ms - a.ms) / (b.tokens - a.tokens);
  return { baseMs: a.ms - perTokenMs * a.tokens, perTokenMs };
}

// 给定预处理预算反解输入 token 上限：预算 = base + perToken * 输入，解出输入。
// 这是「上下文预算」这个数该按什么定：先定预处理的容忍值，再换算成 token。
export function budgetForPreprocess(model, { maxPreprocessMs = 1000 } = {}) {
  if (!model || !Number.isFinite(model.baseMs) || !Number.isFinite(model.perTokenMs)) return null;
  if (!Number.isFinite(maxPreprocessMs) || maxPreprocessMs <= 0) return null;
  const room = maxPreprocessMs - model.baseMs;
  if (room <= 0 || model.perTokenMs <= 0) return 0;
  return Math.floor(room / model.perTokenMs);
}

// 给定输入长度预测预处理耗时；系数无效返回 null
export function predictPreprocess(model, inputTokens) {
  if (!model || !Number.isFinite(model.baseMs) || !Number.isFinite(model.perTokenMs)) return null;
  if (!Number.isFinite(inputTokens) || inputTokens < 0) return null;
  return Math.max(0, model.baseMs + model.perTokenMs * inputTokens);
}

// ---------- 2. 上下文预算：只传命中片段，压到目标长度以内 ----------
// 整份文档塞进上下文，输入 3000+ token，预处理的线性项就吃掉一两秒。
// 只取命中的片段能把输入压到 800 以内，线性项随之减到原来的四分之一左右。
const CJK = /[㐀-䶿一-鿿豈-﫿]/;

// 预算按与模型计数一致的系数换算：汉字 1 单位、其他非空白 0.25 单位。
export function unitsOf(text) {
  const s = String(text ?? '');
  let total = 0;
  for (const ch of s) {
    if (CJK.test(ch)) total += 1;
    else if (!/\s/.test(ch)) total += 0.25;
  }
  return Math.round(total * 100) / 100;
}

// 按 unit 截断：从尾部逐字符砍，保证结果不超预算。截断只在单段超出剩余额度时用。
export function truncateToUnits(text, maxUnits) {
  const s = String(text ?? '');
  if (!(maxUnits > 0)) return '';
  let used = 0;
  let out = '';
  for (const ch of s) {
    const cost = CJK.test(ch) ? 1 : (/\s/.test(ch) ? 0 : 0.25);
    if (used + cost > maxUnits + 1e-9) break;
    used += cost;
    out += ch;
  }
  return out;
}

// 按段打分选段直到触及预算；返回选中的段与其估算 token 数。
// 排序键固定（分数降序、原序升序），同一输入重放两次选段完全一致。
export function selectContext(blocks, { budget = 800, query = '' } = {}) {
  const list = (blocks ?? []).map((b, i) => ({
    i,
    text: String(b?.text ?? ''),
    tokens: b?.tokens ?? unitsOf(b?.text ?? ''),
    // 调用方显式给的 token 数不做字符截断，那是它自己的计数器，截了就对不上
    explicit: b?.tokens !== undefined,
    score: b?.score ?? overlapScore(String(b?.text ?? ''), query),
  }));
  // 零预算 = 什么都不传，别退化成「全传」
  if (!(budget > 0)) return { blocks: [], used: 0, dropped: list.length, over: false };
  const ranked = [...list].sort((a, b) => (b.score - a.score) || (a.i - b.i));
  const picked = [];
  let used = 0;
  for (const r of ranked) {
    const room = budget - used;
    if (r.tokens <= room) {
      picked.push({ ...r, truncated: false });
      used += r.tokens;
      continue;
    }
    // 最高分的那段整段放不下时按 budget 截断，而不是一段都不传。
    // 显式给了 token 数的段不做字符截断——那是调用方自己的计数器，截了就对不上。
    if (!picked.length && room > 0 && !r.explicit) {
      const text = truncateToUnits(r.text, room);
      const tokens = unitsOf(text);
      if (text) {
        picked.push({ ...r, text, tokens, truncated: true });
        used += tokens;
      }
    }
  }
  // 恢复原序，避免把文档顺序打乱影响模型理解
  picked.sort((a, b) => a.i - b.i);
  return {
    blocks: picked.map(({ i, text, tokens, score, truncated }) => ({ i, text, tokens, score, truncated })),
    used: Math.round(used * 100) / 100,
    dropped: list.length - picked.length,
    over: used > budget,
  };
}

// 字符集合覆盖率：查询里的字有多大比例在段中出现。无查询给中性分 0.5。
// 空白与标点不参与比较，否则一个空格就把命中率稀释掉。
function overlapScore(text, query) {
  const q = String(query ?? '').trim();
  if (!q) return 0.5;
  const have = new Set(text);
  const wanted = new Set([...q].filter((c) => !/\s/.test(c)));
  if (!wanted.size) return 0.5;
  let hit = 0;
  for (const c of wanted) if (have.has(c)) hit++;
  return hit / wanted.size;
}

// ---------- 3. 网关缓冲：把小数据块攒成一大块再转发，把流式吃掉了 ----------
// 服务端一秒吐五块，网关攒够 size 才转发，于是变成几秒后一次性到达。
// 这是首字延迟的第三段，且最隐蔽：模型侧全优化完，体感仍是「等很久然后一大坨」。
// 两种修正方向：
//   off      —— 缓冲关掉，任何块立即转发；流式一定不被吃，代价是转发次数最多
//   adaptive —— 小块立即转发、大块正常缓冲；非流式照常缓冲
// 另有 buffer 模式保留老默认，用来做对照和估算「不改会损失多少」。
export function forwardPolicy({ isStream, bytes, bufferSize = 4096, forceFlush = false, mode = 'adaptive' } = {}) {
  if (!Number.isFinite(bytes) || bytes < 0) return { flush: false, reason: 'invalid' };
  // 零字节不算数据块，不该触发一次空转发
  if (bytes === 0 && !forceFlush) return { flush: false, reason: 'empty' };
  // 超时保险：攒再久也不能无限等，强制冲刷
  if (forceFlush) return { flush: true, reason: 'timeout' };
  if (mode === 'off') return { flush: true, reason: 'buffer_off' };
  const size = Number.isFinite(bufferSize) && bufferSize > 0 ? bufferSize : 4096;
  // 攒够一块，什么模式都该转发
  if (bytes >= size) return { flush: true, reason: 'large_chunk' };
  if (mode === 'buffer') return { flush: false, reason: 'buffered' };
  // adaptive：只有客户端收得下的流式才小块转发；非流式攒包是合理的
  if (!isStream) return { flush: false, reason: 'not_stream' };
  return { flush: true, reason: 'stream_small' };
}

// 判据放在响应头上而不是请求上：网关看到的是响应，不知道上游意图。
// 声明了 text/event-stream（或 NDJSON 这类逐行流）才算流式，才能走小块直发。
export function detectStream(headers) {
  const get = (name) => {
    if (!headers) return '';
    if (typeof headers.get === 'function') return String(headers.get(name) ?? '');
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === name) return String(headers[key] ?? '');
    }
    return '';
  };
  const contentType = get('content-type').toLowerCase();
  const stream = contentType.includes('text/event-stream')
    || contentType.includes('application/x-ndjson')
    || contentType.includes('application/json-seq');
  return { stream, contentType };
}

// 模拟网关：给定到达序列 [ [到达偏移ms, 字节数] ]，按策略算客户端实际收到首块的时间。
// 用离散事件而不是随机数，保证同一序列重放两次得到同样的分布。
export function simulateGateway(arrivals, { isStream = true, bufferSize = 4096, flushMs = 3000, startMs = 0, mode = 'adaptive' } = {}) {
  const events = (arrivals ?? [])
    .filter((a) => Array.isArray(a) && Number.isFinite(a[0]) && Number.isFinite(a[1]))
    .map(([at, bytes]) => [at, Math.max(0, bytes)])
    .sort((a, b) => a[0] - b[0]);
  if (!events.length) return { firstByteMs: null, deliveries: [], flushed: 0 };
  const deliveries = [];
  let pending = 0;
  let since = null;
  const emit = (atMs, reason) => {
    deliveries.push({ atMs, bytes: pending, reason });
    pending = 0;
    since = null;
  };
  for (const [at, bytes] of events) {
    // 空转超过 flushMs 就先按超时冲刷，别把首块无限拖到下一个到达点。
    // 零字节的心跳也算一次时间推进，所以先判超时再跳过累加。
    if (pending > 0 && since !== null && at - since >= flushMs) emit(since + flushMs, 'timeout');
    if (bytes === 0) continue;
    if (pending === 0) since = at;
    pending += bytes;
    const p = forwardPolicy({ isStream, bytes: pending, bufferSize, mode });
    if (p.flush) emit(at, p.reason);
  }
  // 响应结束时残余必须发出；否则尾部数据永远到不了客户端
  if (pending > 0) emit(events[events.length - 1][0], 'end');
  deliveries.sort((a, b) => (a.atMs - b.atMs) || (a.bytes - b.bytes));
  return {
    firstByteMs: startMs + deliveries[0].atMs,
    deliveries,
    flushed: deliveries.filter((d) => d.reason === 'timeout').length,
  };
}

// 两种模式的取舍量化：缓冲开则转发次数少（网络开销小），但首块晚；
// 自适应则首块早，代价是转发次数多。给同一份到达序列，两种模式各跑一次。
export function gatewayTradeoff(arrivals, { isStream = true, bufferSize = 4096, flushMs = 3000 } = {}) {
  const run = (mode) => {
    const r = simulateGateway(arrivals, { isStream, bufferSize, flushMs, mode });
    return { mode, firstByteMs: r.firstByteMs, forwards: r.deliveries.length };
  };
  const buffered = run('buffer');
  const adaptive = run('adaptive');
  return {
    buffered,
    adaptive,
    // 自适应用更多转发换更早的首块；非流式时两者应当一致
    extraForwards: adaptive.forwards - buffered.forwards,
    firstByteGainMs: buffered.firstByteMs !== null && adaptive.firstByteMs !== null
      ? buffered.firstByteMs - adaptive.firstByteMs
      : null,
  };
}

// ---------- 4. 流式 vs 任务 id 轮询：各算一次首字延迟与实现复杂度 ----------
// 流式：首块即首字，等待感好；但要处理连接、心跳与上面的网关缓冲。
// 轮询：先立即回任务 id，首字要等一个轮询间隔；前端实现简单，但用户全程在等。
// 两项按固定权重合成：首字延迟权重 0.6、复杂度权重 0.4，越小越好。
export const STREAM_COMPLEXITY = 3;
export const POLL_COMPLEXITY = 1;

export function compareDelivery({
  ttftMs = 0,
  pollIntervalMs = 800,
  streamComplexity = STREAM_COMPLEXITY,
  pollComplexity = POLL_COMPLEXITY,
  latencyWeight = 0.6,
} = {}) {
  const w = Math.min(1, Math.max(0, latencyWeight));
  const ttft = Math.max(0, ttftMs);
  const stream = { kind: 'stream', firstVisibleMs: ttft, complexity: streamComplexity };
  const poll = { kind: 'poll', firstVisibleMs: ttft + Math.max(0, pollIntervalMs), complexity: pollComplexity };
  // 复杂度按两者最大值归一，免得 1~3 的整数尺度和毫秒尺度直接相加被复杂度吃掉
  const maxComplexity = Math.max(streamComplexity, pollComplexity, 1);
  const scoreOf = (o) => w * o.firstVisibleMs / 1000 + (1 - w) * (o.complexity / maxComplexity);
  // 同分时优先流式：体感是用户最直接的反馈
  const options = [stream, poll].sort((a, b) => (scoreOf(a) - scoreOf(b)) || (a.kind === 'stream' ? -1 : 1));
  return { options, choice: options[0], scores: { stream: scoreOf(stream), poll: scoreOf(poll) } };
}

// ---------- 5. 三个数：上下文预算、网关策略、首字上界 ----------
// 这三个数是有默认值的配置，不是拍脑袋：预算由预处理容忍值反解，
// 网关策略由响应头声明决定，上界按 P95 达标来卡。
export const DEFAULT_CONTEXT_BUDGET = 800;

export function latencySettings({ contextBudget = DEFAULT_CONTEXT_BUDGET, sloMs = 1000, headers } = {}) {
  const declared = detectStream(headers);
  return {
    // 数 1：上下文预算。默认 800，可用 budgetForPreprocess 按模型系数反解。
    contextBudget,
    contextBudgetReason: `预算 ${contextBudget}：整份文档 3000+ token 时线性预处理吃掉一两秒，压到这个量级后线性项随之下降`,
    // 数 2：网关缓冲策略。响应头声明了流式才小块直发，否则照常缓冲省网络开销。
    gatewayMode: declared.stream ? 'adaptive' : 'buffer',
    gatewayReason: declared.stream
      ? '响应头声明了流式：小块立即转发、大块正常缓冲'
      : '响应头未声明流式：攒包转发，减少网络开销',
    // 数 3：首字延迟上界。按 P95 达标，卡住大多数请求而不是被平均值掩盖。
    ttftBoundMs: sloMs,
    ttftBoundReason: `上界 ${sloMs}ms：要卡住 95% 的请求；平均值会被少数慢请求拉平`,
    stream: declared.stream,
    contentType: declared.contentType,
  };
}

// 首字延迟上界：按 P95 达标，而不是平均值。
// 平均值会被少数极慢请求拉平；上界要能卡住「大多数请求」。
export function ttftSLO(samples, { sloMs = 1000 } = {}) {
  const list = (samples ?? []).filter((s) => Number.isFinite(s) && s >= 0);
  if (!list.length || !(sloMs > 0)) return { rate: 0, ok: false, p95: null, avg: null };
  const sorted = [...list].sort((a, b) => a - b);
  // 最近秩法，样本小时不会退化成 0 或 1
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(0.95 * sorted.length) - 1));
  const rate = list.filter((s) => s <= sloMs).length / list.length;
  return {
    rate,
    ok: rate >= 0.95,
    p95: sorted[idx],
    avg: Math.round((list.reduce((a, s) => a + s, 0) / list.length) * 100) / 100,
  };
}

// 整套计划：上下文预算 -> 预处理预测 -> 网关策略 -> 拆解，一次算出来。
// 同一份对话两次重放用的就是同一份输入——确定性来自这里，不来自时间戳。
export function planRequest({
  queueMs = 0,
  blocks = [],
  query = '',
  contextBudget = 800,
  genMs = 0,
  model = null,
  isStream = null,
  headers = null,
  bufferSize = 4096,
  flushMs = 3000,
  mode = 'adaptive',
} = {}) {
  // 优先级：显式 isStream > 响应头声明 > 默认按流式处理
  const streamFlag = typeof isStream === 'boolean'
    ? isStream
    : (headers ? detectStream(headers).stream : true);
  const sel = selectContext(blocks, { budget: contextBudget, query });
  const inputTokens = sel.used;
  const preprocessMs = model ? predictPreprocess(model, inputTokens) ?? 0 : 0;
  // 首块是否被网关扣住：只看首块，按策略判定，不展开整条到达序列
  const gateway = sel.blocks.length
    ? forwardPolicy({ isStream: streamFlag, bytes: Math.max(sel.blocks[0].tokens, 1), bufferSize, mode })
    : { flush: true, reason: 'empty' };
  // 被扣住时首块要等到超时或攒满；用 flushMs 作为上界估计
  const transitMs = gateway.flush ? 0 : flushMs;
  const d = decompose({ queueMs, preprocessMs, transitMs, genMs });
  return { ...d, context: { used: inputTokens, budget: contextBudget, dropped: sel.dropped }, gateway, stream: streamFlag };
}

// ---------- 6. 三个结论误差不超过两成 ----------
// 预测和实测差太多就明确报不一致，而不是悄悄放过。
export function withinTolerance(predicted, actual, tolerance = 0.2) {
  if (!Number.isFinite(predicted) || !Number.isFinite(actual)) return false;
  const base = Math.max(Math.abs(actual), 1);
  return Math.abs(predicted - actual) / base <= tolerance;
}

// conclusions: [{ name, predicted, actual }]，三个数逐项核对
export function checkConclusions(conclusions, { tolerance = 0.2 } = {}) {
  const list = (conclusions ?? []).map((c) => ({
    name: c?.name ?? 'unnamed',
    predicted: c?.predicted,
    actual: c?.actual,
    relErr: Number.isFinite(c?.predicted) && Number.isFinite(c?.actual)
      ? Math.abs(c.predicted - c.actual) / Math.max(Math.abs(c.actual), 1)
      : null,
    ok: withinTolerance(c?.predicted, c?.actual, tolerance),
  }));
  return { ok: list.length > 0 && list.every((c) => c.ok), tolerance, conclusions: list };
}

// ---------- 7. 重放：同一份对话两次，要给同样的首字延迟分布 ----------
// 做法是把整条链路写成纯函数链：选段、预测、拆解、网关判定全部确定。
// 任何一步引入 Math.random 或时钟都会破坏可重放性，所以分布必须由输入完全决定。
export function replay(session, options = {}) {
  const steps = (session?.steps ?? []).map((s, i) => {
    const plan = planRequest({
      queueMs: s.queueMs ?? 0,
      blocks: s.blocks ?? session.blocks ?? [],
      query: s.query ?? session.query ?? '',
      contextBudget: s.contextBudget ?? options.contextBudget ?? 800,
      genMs: s.genMs ?? 0,
      model: s.model ?? session.model ?? null,
      isStream: s.isStream ?? options.isStream ?? true,
      bufferSize: s.bufferSize ?? options.bufferSize ?? 4096,
      flushMs: s.flushMs ?? options.flushMs ?? 3000,
      mode: s.mode ?? options.mode ?? 'adaptive',
    });
    return {
      index: i,
      ttftMs: plan.ttftMs,
      totalMs: plan.totalMs,
      dominant: plan.dominant,
      contextUsed: plan.context.used,
      transitMs: plan.parts.find((p) => p.name === 'transit').ms,
    };
  });
  const ttfts = steps.map((s) => s.ttftMs);
  const sorted = [...ttfts].sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null;
  return {
    steps,
    distribution: {
      n: ttfts.length,
      min: ttfts.length ? sorted[0] : null,
      max: ttfts.length ? sorted[sorted.length - 1] : null,
      median,
      ttfts,
    },
  };
}

// 两次重放是否一致：分布里每个样本、每步数值都要完全相同。
// 只比 min/max/median 不够——中间那几步可能悄悄漂移。
export function sameReplay(a, b) {
  if (!a || !b) return false;
  const x = a.distribution ?? {}, y = b.distribution ?? {};
  if (x.n !== y.n || x.min !== y.min || x.max !== y.max || x.median !== y.median) return false;
  const xt = x.ttfts ?? [], yt = y.ttfts ?? [];
  if (xt.length !== yt.length) return false;
  for (let i = 0; i < xt.length; i++) if (xt[i] !== yt[i]) return false;
  const xs = a.steps ?? [], ys = b.steps ?? [];
  if (xs.length !== ys.length) return false;
  for (let i = 0; i < xs.length; i++) {
    if (xs[i].ttftMs !== ys[i].ttftMs || xs[i].totalMs !== ys[i].totalMs) return false;
    if (xs[i].contextUsed !== ys[i].contextUsed || xs[i].transitMs !== ys[i].transitMs) return false;
  }
  return true;
}
