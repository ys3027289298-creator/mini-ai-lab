import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calibrate, costEnvelope } from '../src/calibrate.mjs';

test('校准：估算准确时 MAPE 低、安全系数为 1', () => {
  const samples = [
    { text: '你好世界', actual: 4 },
    { text: '一二三四', actual: 4 },
  ];
  const r = calibrate(samples, 0.2);
  assert.equal(r.withinTolerance, true);
  assert.equal(r.safetyFactor, 1);
  assert.equal(r.n, 2);
});

test('系统性高估超过 +20% 时安全系数 < 1 把估算压回包络', () => {
  const samples = [
    { text: 'abcdefgh', actual: 1 }, // 估算 2，高估 100%
    { text: 'abcdefgh', actual: 1 },
  ];
  const r = calibrate(samples, 0.2);
  assert.ok(r.safetyFactor < 1);
});

test('成本包络宽度为 ±20%', () => {
  const e = costEnvelope(100, { tolerance: 0.2 });
  assert.equal(e.low, 80);
  assert.equal(e.point, 100);
  assert.equal(e.high, 120);
});

test('空样本安全返回', () => {
  const r = calibrate([]);
  assert.equal(r.n, 0);
  assert.equal(r.withinTolerance, true);
});
