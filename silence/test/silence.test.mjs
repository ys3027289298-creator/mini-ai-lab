
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detect, cut, drift } from '../src/silence.mjs';

test('低音量连续帧被判为静音', () => {
  const frames = [
    { start: 0, end: 100, volume: 0.8 },
    { start: 100, end: 200, volume: 0.02 },
    { start: 200, end: 300, volume: 0.03 },
    { start: 300, end: 400, volume: 0.7 },
  ];
  const r = detect(frames, { threshold: 0.1, minMs: 150 });
  assert.equal(r.length, 1);
  assert.deepEqual(r[0], { start: 100, end: 300 });
});

test('短于 minMs 的静音被忽略', () => {
  const frames = [{ start: 0, end: 100, volume: 0.01 }, { start: 100, end: 200, volume: 0.9 }];
  assert.equal(detect(frames, { minMs: 200 }).length, 0);
});

test('切点落在目标前最近的静音上', () => {
  const silences = [{ start: 28000, end: 28400 }];
  const r = cut(60000, silences, { targetMs: 30000, minMs: 5000 });
  assert.equal(r[0].end, 28000);
  assert.equal(r[1].start, 28000);
  assert.equal(r.at(-1).end, 60000);
});

test('窗口内没有静音时按目标长度硬切', () => {
  const r = cut(40000, [], { targetMs: 30000, minMs: 10000 });
  assert.equal(r[0].end, 30000);
});

test('偏移逐块累加正确时无漂移', () => {
  const blocks = [
    { index: 0, offset: 0, duration: 10000 },
    { index: 1, offset: 10000, duration: 10000 },
    { index: 2, offset: 20000, duration: 10000 },
  ];
  assert.equal(drift(blocks).ok, true);
});

test('漏加块起点会被检出并给出累计缺口', () => {
  const blocks = [
    { index: 0, offset: 0, duration: 10000 },
    { index: 1, offset: 0, duration: 10000 },
    { index: 2, offset: 10000, duration: 10000 },
  ];
  const r = drift(blocks);
  assert.equal(r.ok, false);
  assert.equal(r.maxGap, 10000);
  assert.equal(r.errors[0].index, 1);
});
