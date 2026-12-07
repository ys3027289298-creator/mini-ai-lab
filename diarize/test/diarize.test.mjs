
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enroll, similarity, assign, overlap, tag } from '../src/diarize.mjs';

test('质心是各维的平均向量', () => {
  const p = enroll('甲', [[1, 1], [3, 3]]);
  assert.deepEqual(p.centroid, [2, 2]);
  assert.equal(p.speaker, '甲');
});

test('同向向量相似度为 1，正交为 0', () => {
  assert.equal(similarity([1, 0], [2, 0]), 1);
  assert.equal(similarity([1, 0], [0, 1]), 0);
});

test('超过阈值归为最相似的说话人', () => {
  const profiles = [enroll('甲', [[1, 0]]), enroll('乙', [[0, 1]])];
  assert.equal(assign([0.9, 0.1], profiles, { threshold: 0.7 }).speaker, '甲');
});

test('都不过阈值时标未知而不是硬派', () => {
  const profiles = [enroll('甲', [[1, 0]])];
  const r = assign([0.5, 0.5], profiles, { threshold: 0.9 });
  assert.equal(r.speaker, 'unknown');
});

test('不同说话人时间相交判为同时说话', () => {
  const utts = [
    { speaker: '甲', start: 0, end: 1000 },
    { speaker: '乙', start: 800, end: 1600 },
  ];
  const r = overlap(utts, { toleranceMs: 100 });
  assert.equal(r.length, 1);
  assert.equal(r[0].ms, 200);
});

test('同一说话人的相交不算重叠对话', () => {
  const utts = [
    { speaker: '甲', start: 0, end: 1000 },
    { speaker: '甲', start: 800, end: 1600 },
  ];
  assert.equal(overlap(utts).length, 0);
});

test('tag 给每条话挂上说话人并按时间排序', () => {
  const profiles = [enroll('甲', [[1, 0]]), enroll('乙', [[0, 1]])];
  const utts = [
    { text: '第二句', start: 500, end: 900, embedding: [0, 1] },
    { text: '第一句', start: 0, end: 400, embedding: [1, 0] },
  ];
  const r = tag(utts, profiles, { threshold: 0.5 });
  assert.deepEqual(r.map((u) => u.speaker), ['甲', '乙']);
  assert.deepEqual(r.map((u) => u.text), ['第一句', '第二句']);
});
