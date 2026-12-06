
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { score, applyIntensity, label, aggregate } from '../src/sentiment.mjs';

const lex = { good: 2, bad: -2, great: 3 };
test('正向词加分', () => {
  assert.equal(score(['good'], lex), 2);
});
test('负向词减分', () => {
  assert.equal(score(['bad'], lex), -2);
});
test('否定词翻转', () => {
  assert.equal(score(['not', 'good'], lex), -2);
});
test('未知词忽略', () => {
  assert.equal(score(['xyz', 'good'], lex), 2);
});
test('程度副词放大', () => {
  assert.equal(applyIntensity(['very', 'good'], lex, { very: 2 }), 4);
});
test('程度副词缩小', () => {
  assert.equal(applyIntensity(['slightly', 'bad'], lex, { slightly: 0.5 }), -1);
});
test('阈值判正', () => {
  assert.equal(label(3), 'positive');
});
test('阈值判负', () => {
  assert.equal(label(-3), 'negative');
});
test('中间判中性', () => {
  assert.equal(label(0), 'neutral');
});
test('聚合取平均', () => {
  assert.equal(aggregate([2, 4]).mean, 3);
});
test('空数组中性', () => {
  assert.equal(aggregate([]).label, 'neutral');
});
