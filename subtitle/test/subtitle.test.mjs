
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render, validate, error, consistent, choose } from '../src/subtitle.mjs';

const items = [
  { text: '第一句', start: 0, end: 1000 },
  { text: '第二句', start: 1000, end: 2000 },
  { text: '第三句', start: 2000, end: 3000 },
];

test('按当前时间渲染对应字幕', () => {
  assert.equal(render(items, 1500).text, '第二句');
  assert.equal(render(items, 500).text, '第一句');
});

test('落在区间外不显示字幕', () => {
  assert.equal(render(items, 99999), null);
});

test('乱序输入也能正确渲染', () => {
  const shuffled = [items[2], items[0], items[1]];
  assert.equal(render(shuffled, 2500).text, '第三句');
});

test('合法时间轴通过校验', () => {
  assert.equal(validate(items).ok, true);
});

test('时间倒挂与区间非法被挑出', () => {
  const bad = [
    { text: 'a', start: 1000, end: 900 },
    { text: 'b', start: 800, end: 1200 },
  ];
  const r = validate(bad);
  assert.equal(r.ok, false);
  assert.deepEqual(r.bad.map((x) => x.reason), ['end_before_start', 'non_monotonic']);
});

test('相对误差不超过两成则通过', () => {
  const r = error([
    { subtitleMs: 1000, audioMs: 1000 },
    { subtitleMs: 2100, audioMs: 2000 },
  ], { ratioLimit: 0.2 });
  assert.equal(r.ok, true);
  assert.equal(r.maxRatio, 0.05);
});

test('尾部漂移超两成判失败', () => {
  const r = error([{ subtitleMs: 13000, audioMs: 10000 }], { ratioLimit: 0.2 });
  assert.equal(r.ok, false);
});

test('两次时间轴完全一致', () => {
  assert.equal(consistent(items, items.map((x) => ({ ...x }))).ok, true);
});

test('长度或任一时间不同则不一致', () => {
  const again = items.map((x) => ({ ...x }));
  again[1].start = 1050;
  const r = consistent(items, again);
  assert.equal(r.ok, false);
  assert.deepEqual(r.diff, [1]);
});

test('按延迟与准确率加权选出方案', () => {
  const r = choose([
    { name: '流式', latencyNorm: 0.2, accuracyNorm: 0.8 },
    { name: '整段', latencyNorm: 0.9, accuracyNorm: 0.99 },
  ], { latencyWeight: 0.5, accuracyWeight: 0.5 });
  assert.ok(r.ranked[0].score >= r.ranked[1].score);
  assert.equal(typeof r.best, 'string');
});
