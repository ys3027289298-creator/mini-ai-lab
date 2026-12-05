
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCitations, extractMarkers, validateMarkers, linkify } from '../src/cite.mjs';

const chunks = [
  { id: 'c1', source: 'https://a.com/1', text: 'alpha beta gamma' },
  { id: 'c2', source: 'https://b.com/2', text: 'delta epsilon' },
];

test('按使用顺序编号', () => {
  const r = buildCitations(chunks, ['c2', 'c1']);
  assert.equal(r[0].id, 'c2');
  assert.equal(r[0].index, 1);
});
test('引用不存在的片段被跳过', () => {
  assert.equal(buildCitations(chunks, ['zzz']).length, 0);
});
test('片段带截断摘要', () => {
  assert.ok(buildCitations(chunks, ['c1'])[0].snippet.length > 0);
});

test('提取标记去重排序', () => {
  assert.deepEqual(extractMarkers('a[2] b[1] c[2]'), [1, 2]);
});
test('无标记返回空', () => {
  assert.deepEqual(extractMarkers('plain'), []);
});

test('标记与引用一致通过', () => {
  const cites = buildCitations(chunks, ['c1', 'c2']);
  assert.equal(validateMarkers('x[1] y[2]', cites).ok, true);
});
test('引用越界被检出', () => {
  const cites = buildCitations(chunks, ['c1']);
  const r = validateMarkers('x[5]', cites);
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, [5]);
});
test('未使用的引用被列出', () => {
  const cites = buildCitations(chunks, ['c1', 'c2']);
  assert.deepEqual(validateMarkers('x[1]', cites).unused, [2]);
});

test('链接化替换 marker', () => {
  const cites = buildCitations(chunks, ['c1']);
  assert.ok(linkify('see [1]', cites).includes('https://a.com/1'));
});
test('未知 marker 原样保留', () => {
  assert.equal(linkify('see [9]', []), 'see [9]');
});
