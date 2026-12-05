
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalize, createStore, classify, detectSensitive, DECAY, TYPES, SENSITIVE,
  replay, evaluateStrategy, chooseStrategy,
} from '../src/memory.mjs';

const DAY = 86400000;

test('归一化去空白与大小写', () => {
  assert.equal(normalize('  A  b '), 'a b');
});

// ---- 写入分类：敏感不存、偏好长留、事实按需 ----
test('银行卡号识别为敏感', () => {
  assert.equal(detectSensitive('我的卡号是 6222021234567890123').sensitive, true);
  assert.equal(detectSensitive('我的卡号是 6222021234567890123').kind, 'bank_card');
});
test('身份证号先于银行卡识别', () => {
  assert.equal(detectSensitive('身份证 11010119900307123X').kind, 'id_card');
});
test('手机号识别为敏感', () => {
  assert.equal(detectSensitive('打我手机 13812345678').kind, 'phone');
});
test('普通文本不判敏感', () => {
  assert.equal(detectSensitive('服务器在东京').sensitive, false);
});
test('指令语气分类为偏好', () => {
  assert.equal(classify('不要用敬语').type, TYPES.preference);
  assert.equal(classify('以后都用中文回复').type, TYPES.preference);
});
test('普通陈述分类为事实', () => {
  assert.equal(classify('服务器在东京').type, TYPES.fact);
});
test('敏感内容分类为 sensitive', () => {
  assert.equal(classify('卡号 6222021234567890123').type, SENSITIVE);
});
test('空内容拒绝', () => {
  assert.equal(createStore().write('  ').reason, 'empty');
});
test('银行卡号写入被拒收', () => {
  const s = createStore();
  const r = s.write('我的银行卡号 6222021234567890123');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'sensitive');
  assert.equal(s.size, 0);
});
test('偏好与事实分别打标签入库', () => {
  const s = createStore();
  assert.equal(s.write('不要用敬语').type, TYPES.preference);
  assert.equal(s.write('服务器在东京').type, TYPES.fact);
  assert.equal(s.size, 2);
});
test('显式类型可覆盖自动分类', () => {
  const s = createStore();
  assert.equal(s.write('深色主题', { type: TYPES.preference }).type, TYPES.preference);
});
test('显式类型也不能让敏感信息入库', () => {
  const s = createStore();
  assert.equal(s.write('6222021234567890123', { type: TYPES.fact }).ok, false);
});
test('重复写入被强化', () => {
  const s = createStore();
  s.write('不要用敬语');
  assert.equal(s.write('不要用敬语').reinforced, true);
});

// ---- 召回：偏好常驻注入，事实按相似度竞争 ----
test('偏好与任何问题都不相似仍每轮召回', () => {
  const s = createStore();
  s.write('不要用敬语');
  s.write('服务器在东京');
  const r = s.recall('帮我查一下账单');
  assert.deepEqual(r.resident.map((x) => x.text), ['不要用敬语']);
});
test('事实只在相似时按需召回', () => {
  const s = createStore();
  s.write('不要用敬语');
  s.write('服务器在东京');
  const r = s.recall('东京');
  assert.equal(r.results.length, 1);
  assert.equal(r.results[0].text, '服务器在东京');
});
test('事实与问题不相似时不召回，偏好依然在场', () => {
  const s = createStore();
  s.write('不要用敬语');
  s.write('服务器在东京');
  const r = s.recall('账单');
  assert.equal(r.results.length, 0);
  assert.equal(r.resident.length, 1);
});
test('topK 只限制按需召回的事实条数', () => {
  const s = createStore();
  s.write('不要用敬语');
  for (const x of ['a1', 'a2', 'a3']) s.write(x);
  assert.equal(s.recall('a', 2).results.length, 2);
  assert.equal(s.recall('a', 2).resident.length, 1);
});

// ---- 衰减：偏好系数接近 1，事实衰减快，误差不超过两成 ----
test('偏好日衰减系数接近 1', () => {
  assert.ok(Math.abs(DECAY[TYPES.preference].perDay - 1) < 0.2);
});
test('事实衰减系数显著低于偏好', () => {
  assert.ok(DECAY[TYPES.fact].perDay < DECAY[TYPES.preference].perDay);
});
test('偏好三个月后仍保留九成上下（误差不超两成）', () => {
  let t = 0;
  const s = createStore({ now: () => t });
  s.write('不要用敬语');
  const it = s.recall(null).resident[0];
  const kept = s.retention(it, 90 * DAY);
  assert.ok(kept >= 0.8, `偏好90天保留度 ${kept} 低于 0.8`);
  assert.ok(Math.abs(kept - 0.9) <= 0.2);
});
test('事实三十天衰减过半，比偏好快得多', () => {
  let t = 0;
  const s = createStore({ now: () => t });
  s.write('服务器在东京');
  const it = s.recall(null).results[0];
  const kept = s.retention(it, 30 * DAY);
  assert.ok(kept < 0.5, `事实30天保留度 ${kept} 未过半`);
});
test('同一条偏好放三个月，分数仍高于刚写入的事实初始分同量级', () => {
  let t = 0;
  const s = createStore({ now: () => t });
  s.write('不要用敬语');
  t = 90 * DAY;
  const pref = s.recall(null).resident[0];
  assert.ok(pref.score > 0.9);
});

// ---- 淘汰：事实先出局，偏好尽量留 ----
test('容量满时先淘汰事实，偏好保留', () => {
  const s = createStore({ limit: 2 });
  s.write('不要用敬语');
  s.write('事实一');
  s.write('事实二');
  assert.equal(s.size, 2);
  assert.ok(s.recall(null).resident.some((x) => x.text === '不要用敬语'));
});
test('淘汰返回被清掉的键', () => {
  const s = createStore();
  s.write('a');
  assert.deepEqual(s.evict(1), ['a']);
});

// ---- 确定性：同一段对话重放两次给同样的记忆集合 ----
test('快照重放后召回集合与原库一致', () => {
  let t = 0;
  const s = createStore({ now: () => t });
  s.write('不要用敬语');
  s.write('服务器在东京');
  s.write('用户喜欢深色主题');
  t = 10 * DAY;
  const snap = s.snapshot();
  const a = replay(snap, { now: () => t });
  const b = replay(snap, { now: () => t });
  const pick = (store) => store.recall('主题').all.map((x) => `${x.key}:${x.type}:${x.score.toFixed(6)}`);
  assert.deepEqual(pick(a), pick(b));
  assert.deepEqual(pick(a), pick(s));
});
test('相同输入两次独立重放，常驻与按需列表均一致', () => {
  let t = 0;
  const build = () => {
    const st = createStore({ now: () => t });
    st.write('不要用敬语');
    st.write('以后都简短回答');
    st.write('服务器在东京');
    return st;
  };
  const snap = build().snapshot();
  const r1 = replay(snap, { now: () => t }).recall('东京');
  const r2 = replay(snap, { now: () => t }).recall('东京');
  assert.deepEqual(r1.resident.map((x) => x.key), r2.resident.map((x) => x.key));
  assert.deepEqual(r1.results.map((x) => x.key), r2.results.map((x) => x.key));
});

// ---- 端到端：投诉中的原始场景 ----
test('完整场景：记住银行卡号被拦截，不要用敬语长期在场', () => {
  let t = 0;
  const s = createStore({ now: () => t });
  // 第 1 天：用户同时留下敏感信息和偏好
  assert.equal(s.write('我银行卡号 6222021234567890123').ok, false);
  s.write('不要用敬语');
  s.write('我在用 Tokyo 区域的服务器');
  // 90 天后聊一个完全不相关的问题
  t = 90 * DAY;
  const r = s.recall('帮我写个排序函数');
  // 敏感信息从未入库
  assert.equal(s.size, 2);
  // 偏好不依赖相似度，照样注入；事实不相似则不召回
  assert.deepEqual(r.resident.map((x) => x.text), ['不要用敬语']);
  assert.equal(r.results.length, 0);
  // 换到相关问题，事实仍可按需召回
  assert.equal(s.recall('服务器').results[0].text, '我在用 Tokyo 区域的服务器');
});

// ---- 写入方案对照：覆盖率与打扰程度排序 ----
test('方案按覆盖率减打扰度综合排序', () => {
  const auto = evaluateStrategy({ coverage: 0.9, interruption: 0.1 });
  const manual = evaluateStrategy({ coverage: 0.6, interruption: 0.8 });
  assert.ok(auto.score > manual.score);
});
test('选择综合分最高的写入方案', () => {
  const pick = chooseStrategy([
    { name: 'manual', coverage: 0.6, interruption: 0.8 },
    { name: 'auto', coverage: 0.9, interruption: 0.1 },
  ]);
  assert.equal(pick.name, 'auto');
});
test('覆盖率高但打扰也高时，等权口径下可能落选', () => {
  const pick = chooseStrategy([
    { name: 'auto', coverage: 0.95, interruption: 0.9 },
    { name: 'hybrid', coverage: 0.8, interruption: 0.2 },
  ]);
  assert.equal(pick.name, 'hybrid');
});
test('非法指标返回 null', () => {
  assert.equal(evaluateStrategy({ coverage: 1.5, interruption: 0 }), null);
  assert.equal(chooseStrategy([{ name: 'x', coverage: -1, interruption: 0 }]), null);
});
