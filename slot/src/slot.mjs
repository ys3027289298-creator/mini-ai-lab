
// 槽位填充：必填检查、类型校验、覆盖、缺失追问
export function fill(current, incoming, { overwrite = true } = {}) {
  const out = { ...current };
  const filled = [];
  for (const [k, v] of Object.entries(incoming)) {
    if (v === undefined || v === null) continue;
    // 已有值的不要被空字符串覆盖，那是模型没听清
    if (!overwrite && out[k] !== undefined) continue;
    if (v === '' && out[k] !== undefined) continue;
    out[k] = v;
    filled.push(k);
  }
  return { slots: out, filled };
}

// 校验：类型不对的要指出而不是静默丢弃
export function validate(slots, schema) {
  const errors = [];
  for (const [k, spec] of Object.entries(schema)) {
    const v = slots[k];
    if (v === undefined) {
      if (spec.required) errors.push({ slot: k, reason: 'missing' });
      continue;
    }
    if (spec.type === 'number' && typeof v !== 'number') errors.push({ slot: k, reason: 'type' });
    if (spec.pattern && !spec.pattern.test(String(v))) errors.push({ slot: k, reason: 'pattern' });
    if (spec.enum && !spec.enum.includes(v)) errors.push({ slot: k, reason: 'enum' });
  }
  return { ok: errors.length === 0, errors };
}

// 追问：一次只问一个，问最关键的（必填且缺失的第一项）
export function ask(schema, slots) {
  for (const [k, spec] of Object.entries(schema)) {
    if (spec.required && slots[k] === undefined) return { slot: k, question: spec.question ?? `请提供${k}` };
  }
  return null;
}

// 归一化：日期、金额这类要统一格式，否则下游要处理各种写法
export function normalize(slots, rules = {}) {
  const out = { ...slots };
  for (const [k, fn] of Object.entries(rules)) if (out[k] !== undefined) out[k] = fn(out[k]);
  return out;
}

// ---- 多轮槽位：增量合并、重置、相对时间 ----
// 三个关键决策都做成显式规则而不是临场判断，同一段对话重放两次必须得到同样的结果

// 易变槽：日期时间每轮都可能改口，默认覆盖；地点/人物这类稳定槽默认保留、有分歧上报
const VOLATILE_SLOTS = new Set(['date', 'time', 'datetime']);

// 重置指令词：否定或清空类，命中即判定本轮推倒重来。词表固定，保证判定可复放
const RESET_RULES = [
  { name: 'restart', re: /重新(说|来|填|开始)|重来/ },
  { name: 'cancel', re: /算了|不要了|取消/ },
  { name: 'clear', re: /清空|清除|清零|全部去掉/ },
  { name: 'switch_topic', re: /换一个|换个话题|换个(事情|问题)|另一个/ },
];

// 重置判定：依据就是指令里有没有否定/清空类的词，不靠模型自由发挥
export function isReset(utterance, { rules = RESET_RULES } = {}) {
  const text = String(utterance ?? '');
  const hit = rules.find(({ re }) => re.test(text));
  return { reset: Boolean(hit), matched: hit ? hit.name : null };
}

// 带来源的状态：slots 存值，provenance 记每个槽是本轮显式给出还是沿用历史
export function createTrackedState() {
  return { turn: 0, slots: {}, provenance: {}, resetAt: null };
}

function sameSlot(a, b) {
  if (a === b) return true;
  if (a && b && typeof a === 'object' && typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b);
  return false;
}

// 增量合并：只更新本轮显式给出的槽，没提到的原样沿用；覆盖/保留按槽类型定
export function mergeTracked(state, incoming, { schema = {}, turn = state.turn + 1 } = {}) {
  const slots = { ...state.slots };
  const provenance = { ...state.provenance };
  const filled = [];
  const conflicts = [];
  for (const [k, v] of Object.entries(incoming ?? {})) {
    if (v === undefined || v === null || v === '') continue;
    const spec = schema[k] ?? {};
    const mode = spec.merge ?? (VOLATILE_SLOTS.has(k) ? 'overwrite' : 'keep');
    if (slots[k] !== undefined && mode === 'keep' && !sameSlot(slots[k], v)) {
      // 稳定槽已有新值冲突：保留旧值，把分歧抛给上层找用户确认，不静默覆盖
      conflicts.push({ slot: k, kept: slots[k], incoming: v });
      continue;
    }
    slots[k] = v;
    provenance[k] = { source: 'explicit', turn };
    filled.push(k);
  }
  // 本轮没提到的旧槽标为沿用，「显式给出」和「沿用上次」就此区分开
  for (const k of Object.keys(slots)) {
    if (!filled.includes(k)) provenance[k] = { ...(provenance[k] ?? {}), source: 'inherited' };
  }
  return { state: { ...state, turn, slots, provenance }, filled, conflicts };
}

// 一轮入口：先判重置（重置后所有槽清空，再吃本轮抽取），后做增量合并
// now 由调用方注入，逻辑内不读系统时钟，这是重放确定性的前提
export function applyTurn(state, utterance, extracted, { now = 0, schema = {}, rules } = {}) {
  const turn = state.turn + 1;
  const r = isReset(utterance, { rules });
  const base = r.reset
    ? { ...createTrackedState(), resetAt: turn, resetBy: r.matched }
    : state;
  const m = mergeTracked(base, extracted, { schema, turn });
  return { ...m, reset: r.reset, matched: r.matched, now };
}

// 整段重放：抽取结果可直接随轮次给（slots）或传抽取函数；时间戳固定在 transcript 里
export function replay(transcript, { schema, rules, extract } = {}) {
  let state = createTrackedState();
  const log = [];
  for (const turn of transcript) {
    const extracted = extract ? extract(turn.text, turn) : (turn.slots ?? {});
    const r = applyTurn(state, turn.text, extracted, { now: turn.at ?? 0, schema, rules });
    state = r.state;
    log.push({
      turn: state.turn, reset: r.reset, matched: r.matched,
      slots: state.slots, provenance: state.provenance, conflicts: r.conflicts,
    });
  }
  return { state, log };
}

// ---- 相对时间：说出时只记说法和基准，执行那一刻才归一化 ----
const DATE_TERMS = [
  ['大前天', -3], ['大后天', 3],
  ['前天', -2], ['昨天', -1],
  ['今天', 0], ['明天', 1], ['后天', 2],
];

// 日期说法转成「偏移 + 说出时基准」，不在收到消息时就钉死成绝对日期
export function parseDate(text, anchorMs) {
  const s = String(text ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return { __rel: false, kind: 'date', iso: s };
  const hit = DATE_TERMS.find(([w]) => s.includes(w));
  if (!hit) return null;
  return { __rel: true, kind: 'date', offset: hit[1], expr: hit[0], anchor: anchorMs };
}

// 钟点不是相对时间，抽到即可结构化；下午/晚上做十二小时制换算
const CN_DIGITS = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_NUM = '(?:[0-9]{1,2}|十[一二]?|[一二两三四五六七八九])';

function cnNum(s) {
  if (/^[0-9]+$/.test(s)) return Number(s);
  if (s === '十') return 10;
  if (s.startsWith('十')) return 10 + CN_DIGITS[s[1]];
  const i = s.indexOf('十');
  if (i > 0) return CN_DIGITS[s[0]] * 10 + CN_DIGITS[s.slice(i + 1)];
  return CN_DIGITS[s];
}

export function parseClock(text) {
  const s = String(text ?? '');
  const hm = /(\d{1,2}):(\d{2})/.exec(s);
  if (hm) return { hour: Number(hm[1]), minute: Number(hm[2]) };
  const m = new RegExp(`(凌晨|早上|上午|中午|下午|晚上)?\\s*(${CN_NUM})\\s*点\\s*(半|(${CN_NUM})\\s*分?)?`).exec(s);
  if (!m) return null;
  let hour = cnNum(m[2]);
  if (m[1] === '下午' || m[1] === '晚上') hour = hour === 12 ? 12 : hour + 12;
  else if (m[1] === '凌晨') hour = hour === 12 ? 0 : hour;
  else if (m[1] === '中午') hour = hour < 11 ? hour + 12 : hour;
  else if (m[1] === '上午' || m[1] === '早上') hour = hour === 12 ? 0 : hour;
  const minute = m[3] === '半' ? 30 : m[4] ? cnNum(m[4]) : 0;
  return { hour, minute };
}

// 一句里同时有日期和钟点时合并成一个相对时间值，钟点挂在 clock 上
export function parseDateTime(text, anchorMs) {
  const date = parseDate(text, anchorMs);
  const clock = parseClock(text);
  if (!date && !clock) return null;
  if (date && date.__rel && clock) return { ...date, kind: 'datetime', clock };
  if (date) return date;
  return { __rel: false, kind: 'time', ...clock };
}

export function isRelative(v) {
  return Boolean(v && typeof v === 'object' && v.__rel);
}

function dayFloor(ms, tzOffsetMs) {
  return Math.floor((ms + tzOffsetMs) / 86400000) * 86400000 - tzOffsetMs;
}

// 归一化时机按任务是否延迟执行定：
// deferred（定时任务）用说出时的锚点解，跨零点语义不变；即时执行用当前时刻解
export function resolveTime(value, execMs, { deferred = true, tzOffsetMs = 0 } = {}) {
  if (!isRelative(value)) return value;
  const base = deferred ? value.anchor : execMs;
  const day = dayFloor(base, tzOffsetMs) + (value.offset ?? 0) * 86400000;
  const clock = value.clock;
  const ms = day + (clock ? clock.hour * 3600000 + clock.minute * 60000 : 0);
  return { kind: value.kind, ms, iso: new Date(ms).toISOString(), expr: value.expr };
}

// ---- 抽取策略选型：全量重抽 vs 增量抽取，各算一次准确率与推理成本再排序 ----
// 全量重抽没有残留但每轮都要过全部槽位；增量省推理但依赖上面的合并规则
export function evaluateStrategies(samples, runners) {
  const results = [];
  for (const [strategy, run] of Object.entries(runners)) {
    let hits = 0;
    let total = 0;
    let cost = 0;
    for (const s of samples) {
      const r = run(s);
      cost += r.cost ?? 0;
      for (const [k, expected] of Object.entries(s.expected)) {
        total++;
        if (sameSlot(r.slots?.[k], expected)) hits++;
      }
    }
    results.push({ strategy, accuracy: total ? hits / total : 1, cost });
  }
  // 先比准确率，准确率相同选推理成本低的
  return results.sort((a, b) => (b.accuracy - a.accuracy) || (a.cost - b.cost));
}

// 准确率达标的候选里取排序第一；minAccuracy 就是容许误差的旋钮
export function chooseStrategy(results, { minAccuracy = 0 } = {}) {
  return results.filter((r) => r.accuracy >= minAccuracy)[0] ?? null;
}
