
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fill, validate, ask, normalize,
  isReset, createTrackedState, mergeTracked, applyTurn, replay,
  parseDate, parseClock, parseDateTime, resolveTime, isRelative,
  evaluateStrategies, chooseStrategy,
} from '../src/slot.mjs';

test('填充空槽', () => {
  assert.equal(fill({}, { a: 1 }).slots.a, 1);
});
test('默认覆盖旧值', () => {
  assert.equal(fill({ a: 1 }, { a: 2 }).slots.a, 2);
});
test('不覆盖模式下保留旧值', () => {
  assert.equal(fill({ a: 1 }, { a: 2 }, { overwrite: false }).slots.a, 1);
});
test('空字符串不覆盖已有值', () => {
  assert.equal(fill({ a: 1 }, { a: '' }).slots.a, 1);
});
test('null 被忽略', () => {
  assert.equal(fill({}, { a: null }).slots.a, undefined);
});
test('记录填充了哪些槽', () => {
  assert.deepEqual(fill({}, { a: 1, b: 2 }).filled, ['a', 'b']);
});
test('必填缺失被指出', () => {
  const r = validate({}, { a: { required: true } });
  assert.equal(r.errors[0].reason, 'missing');
});
test('类型不符被指出', () => {
  const r = validate({ a: 'x' }, { a: { type: 'number' } });
  assert.equal(r.errors[0].reason, 'type');
});
test('正则不符被指出', () => {
  const r = validate({ a: 'x' }, { a: { pattern: /^\d+$/ } });
  assert.equal(r.errors[0].reason, 'pattern');
});
test('枚举外被指出', () => {
  const r = validate({ a: 'x' }, { a: { enum: ['y'] } });
  assert.equal(r.errors[0].reason, 'enum');
});
test('合法通过', () => {
  assert.equal(validate({ a: 1 }, { a: { type: 'number', required: true } }).ok, true);
});
test('追问第一个缺失的必填', () => {
  const r = ask({ a: { required: true }, b: { required: true } }, {});
  assert.equal(r.slot, 'a');
});
test('都填了不追问', () => {
  assert.equal(ask({ a: { required: true } }, { a: 1 }), null);
});
test('归一化应用规则', () => {
  assert.equal(normalize({ d: '2026/1/5' }, { d: (s) => s.replace(/\//g, '-') }).d, '2026-1-5');
});
test('没有规则的槽不变', () => {
  assert.equal(normalize({ a: 1 }).a, 1);
});

// ---- 场景一：只给日期改口，时间沿用，并区分显式给出与沿用 ----
test('改口日期：日期覆盖、时间沿用，来源可区分', () => {
  let s = createTrackedState();
  let r = applyTurn(s, '明天下午三点', { date: parseDate('明天', 1000), time: parseClock('下午三点') }, { now: 1000 });
  s = r.state;
  assert.equal(s.slots.time.hour, 15);
  assert.equal(s.provenance.time.source, 'explicit');
  r = applyTurn(s, '改成后天', { date: parseDate('后天', 2000) }, { now: 2000 });
  s = r.state;
  assert.equal(s.slots.date.offset, 2);          // 日期被新值覆盖
  assert.equal(s.slots.time.hour, 15);           // 没提到的时间沿用
  assert.equal(s.provenance.date.source, 'explicit');
  assert.equal(s.provenance.time.source, 'inherited');
});
test('没提到的槽不会被当轮抽进来', () => {
  let s = createTrackedState();
  let r = applyTurn(s, '明天下午三点', { date: parseDate('明天', 0), time: parseClock('下午三点') }, { now: 0 });
  s = r.state;
  r = applyTurn(s, '改成后天', { date: parseDate('后天', 0) }, { now: 0 });
  assert.deepEqual(r.filled, ['date']);
});

// ---- 场景二：重置指令清空所有槽，依据是否定/清空词 ----
test('重新说触发重置，旧槽全部清空', () => {
  let s = createTrackedState();
  let r = applyTurn(s, '明天下午三点开会', { date: parseDate('明天', 0), time: parseClock('下午三点'), topic: '开会' }, { now: 0 });
  s = r.state;
  r = applyTurn(s, '算了，重新说', {}, { now: 0 });
  assert.equal(r.reset, true);
  assert.equal(r.matched, 'restart');
  assert.deepEqual(r.state.slots, {});
  assert.deepEqual(r.state.provenance, {});
  assert.equal(r.state.resetAt, 2);
});
test('清空词与换话题词都算重置', () => {
  assert.equal(isReset('把之前填的都清空吧').matched, 'clear');
  assert.equal(isReset('换个话题').matched, 'switch_topic');
  assert.equal(isReset('取消预订').matched, 'cancel');
});
test('普通改口不触发重置', () => {
  assert.equal(isReset('改成后天').reset, false);
});
test('重置后再填的新槽不带残留', () => {
  const transcript = [
    { text: '明天下午三点在公司开会', at: 0, slots: { date: parseDate('明天', 0), time: parseClock('下午三点'), location: '公司' } },
    { text: '算了，重新说', at: 1000, slots: {} },
    { text: '后天去机场', at: 2000, slots: { date: parseDate('后天', 2000), location: '机场' } },
  ];
  const r = replay(transcript);
  assert.deepEqual(Object.keys(r.state.slots).sort(), ['date', 'location']);
  assert.equal(r.state.slots.location, '机场');
  assert.equal(r.state.provenance.location.source, 'explicit');
});

// ---- 场景三：相对时间在执行那一刻才归一化，跨零点不变义 ----
test('明天被存成偏移加锚点而非绝对日期', () => {
  const v = parseDate('明天', Date.parse('2026-12-06T20:00:00Z'));
  assert.equal(v.__rel, true);
  assert.equal(v.offset, 1);
});
test('延迟执行按锚点解：跨过零点后明天仍是说出时的明天', () => {
  const anchor = Date.parse('2026-12-06T20:00:00Z');
  const v = parseDateTime('明天下午三点', anchor);
  const afterMidnight = Date.parse('2026-12-07T02:00:00Z');
  const d = resolveTime(v, afterMidnight, { deferred: true });
  assert.equal(d.iso, new Date(Date.parse('2026-12-07T15:00:00Z')).toISOString());
});
test('即时执行按当前时刻解', () => {
  const anchor = Date.parse('2026-12-06T20:00:00Z');
  const v = parseDateTime('明天', anchor);
  const afterMidnight = Date.parse('2026-12-07T02:00:00Z');
  const d = resolveTime(v, afterMidnight, { deferred: false });
  assert.equal(d.iso, new Date(Date.parse('2026-12-08T00:00:00Z')).toISOString());
});
test('钟点解析覆盖各类写法', () => {
  assert.deepEqual(parseClock('下午三点'), { hour: 15, minute: 0 });
  assert.deepEqual(parseClock('晚上12点'), { hour: 12, minute: 0 });
  assert.deepEqual(parseClock('凌晨12点半'), { hour: 0, minute: 30 });
  assert.deepEqual(parseClock('中午12点15分'), { hour: 12, minute: 15 });
  assert.deepEqual(parseClock('9:30'), { hour: 9, minute: 30 });
});
test('绝对日期不打相对标记，归一化原样返回', () => {
  const v = parseDate('2026-12-20', 0);
  assert.equal(isRelative(v), false);
  assert.equal(resolveTime(v, 9999).iso, '2026-12-20');
});

// ---- 按槽类型定覆盖策略：易变覆盖、稳定保留并报冲突 ----
test('稳定槽冲突时保留旧值并上报', () => {
  let s = createTrackedState();
  let r = applyTurn(s, '在公司开会', { location: '公司' });
  s = r.state;
  r = mergeTracked(s, { location: '机场' }, { schema: { location: { merge: 'keep' } } });
  assert.equal(r.state.slots.location, '公司');
  assert.equal(r.conflicts[0].slot, 'location');
});
test('易变槽默认覆盖不报冲突', () => {
  let s = createTrackedState();
  let r = applyTurn(s, '明天', { date: parseDate('明天', 0) });
  s = r.state;
  r = mergeTracked(s, { date: parseDate('后天', 1) });
  assert.equal(r.state.slots.date.offset, 2);
  assert.equal(r.conflicts.length, 0);
});
test('换话题若没命中重置词会带残留，所以重置词表是防残留的闸门', () => {
  let s = createTrackedState();
  let r = applyTurn(s, '明天下午三点在公司开会', { date: parseDate('明天', 0), location: '公司' });
  s = r.state;
  // 没有任何否定/清空词，旧槽按增量规则保留——这正是要靠重置指令拦住的反例
  r = applyTurn(s, '查一下汇率', { topic: '汇率' });
  assert.equal(r.state.slots.location, '公司');
  assert.equal(r.reset, false);
  // 带上换话题词则清空历史，本轮新槽正常进入
  r = applyTurn(s, '换个话题，查一下汇率', { topic: '汇率' });
  assert.equal(r.reset, true);
  assert.deepEqual(r.state.slots, { topic: '汇率' });
  assert.equal(r.state.provenance.topic.source, 'explicit');
});

// ---- 确定性：同一段对话重放两次结果完全一致 ----
test('同一段对话重放两次给同样的槽位结果', () => {
  const transcript = [
    { text: '明天下午三点', at: Date.parse('2026-12-06T10:00:00Z'), slots: { date: parseDate('明天', Date.parse('2026-12-06T10:00:00Z')), time: parseClock('下午三点') } },
    { text: '改成后天', at: Date.parse('2026-12-06T11:00:00Z'), slots: { date: parseDate('后天', Date.parse('2026-12-06T11:00:00Z')) } },
    { text: '算了，重新说', at: Date.parse('2026-12-06T12:00:00Z'), slots: {} },
    { text: '大后天上午九点', at: Date.parse('2026-12-06T13:00:00Z'), slots: { date: parseDate('大后天', Date.parse('2026-12-06T13:00:00Z')), time: parseClock('上午九点') } },
  ];
  const a = replay(transcript);
  const b = replay(transcript);
  assert.deepEqual(a.state, b.state);
  assert.deepEqual(a.log, b.log);
  assert.equal(a.state.slots.date.offset, 3);
  assert.equal(a.state.slots.time.hour, 9);
});

// ---- 两种抽取策略各算一次准确率与成本，按这两项排序 ----
test('全量重抽与增量抽取按准确率、成本排序', () => {
  const samples = [
    { expected: { a: 1, b: 2 } },
    { expected: { a: 1, b: 3 } },
  ];
  const ranked = evaluateStrategies(samples, {
    // 全量：每轮重抽全部槽，无残留但每样本成本高
    full: (s) => ({ slots: { ...s.expected }, cost: 10 }),
    // 增量：只抽本轮新槽，成本低但 b 改口后没更新，带残留
    incremental: (s) => ({ slots: { a: 1, b: 2 }, cost: 3 }),
  });
  assert.equal(ranked[0].strategy, 'full');
  assert.equal(ranked[0].accuracy, 1);
  assert.equal(ranked[1].strategy, 'incremental');
  assert.ok(ranked[1].accuracy < 1);
});
test('准确率相同时选成本低的', () => {
  const ranked = evaluateStrategies(
    [{ expected: { a: 1 } }],
    { full: () => ({ slots: { a: 1 }, cost: 10 }), incremental: () => ({ slots: { a: 1 }, cost: 2 }) },
  );
  assert.equal(ranked[0].strategy, 'incremental');
  assert.equal(chooseStrategy(ranked, { minAccuracy: 0.8 }).strategy, 'incremental');
  assert.equal(chooseStrategy(ranked, { minAccuracy: 1.01 }), null);
});
