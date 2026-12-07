
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, intensity, mixed, shift } from '../src/emotion.mjs';

test('正分判正向', () => {
  assert.equal(classify(0.5), 'positive');
});
test('负分判负向', () => {
  assert.equal(classify(-0.5), 'negative');
});
test('中间判中性', () => {
  assert.equal(classify(0), 'neutral');
});
test('大幅为正强度高', () => {
  assert.equal(intensity(0.9), 'high');
});
test('小幅强度低', () => {
  assert.equal(intensity(0.1), 'low');
});
test('混合取和', () => {
  assert.equal(mixed([0.5, -0.2]).score, 0.3);
});
test('混合后判正向', () => {
  assert.equal(mixed([0.5, -0.2]).label, 'positive');
});
test('情绪改善', () => {
  assert.equal(shift(-0.5, 0.5).direction, 'improving');
});
test('情绪恶化', () => {
  assert.equal(shift(0.5, -0.5).direction, 'worsening');
});
test('情绪稳定', () => {
  assert.equal(shift(0.1, 0.2).direction, 'stable');
});
