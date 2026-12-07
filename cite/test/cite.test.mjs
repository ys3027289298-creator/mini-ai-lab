
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCitations, extractMarkers, validateMarkers, linkify, buildRoundTable, verifyRoundAnswer, renderCitationGuide, roundNumberOf } from '../src/cite.mjs';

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

// ---------- 轮次引用：[n] 与原始第 n 轮对应 ----------
const roundTurns = [
  { round: 1, role: 'user', text: '我对青霉素过敏，以前吃阿莫西林起过皮疹。' },
  { round: 2, role: 'assistant', text: '好的，已记录青霉素过敏史。' },
  { round: 3, role: 'assistant', interrupted: true, complete: false, text: '你可以服用阿莫西林……' },
  { role: 'user', text: '那现在呢？' }, // 无显式 round，按位置兜底为 4
];

test('轮次号优先取 round，缺省按位置', () => {
  assert.equal(roundNumberOf({ round: 7 }, 0), 7);
  assert.equal(roundNumberOf({}, 3), 4);
});

test('轮次表编号与原始轮次一一对应且排除打断轮', () => {
  const table = buildRoundTable(roundTurns);
  assert.deepEqual(table.map((c) => c.round), [1, 2, 4]);
  assert.deepEqual(table.map((c) => c.label), ['[1]', '[2]', '[4]']);
  assert.equal(table[0].role, 'user');
  assert.ok(table[0].snippet.includes('青霉素'));
});

test('引用对照说明含每轮摘要', () => {
  const guide = renderCitationGuide(buildRoundTable(roundTurns));
  assert.ok(guide.includes('[1] 第1轮·用户'));
  assert.ok(guide.includes('[2] 第2轮·助手'));
});

test('回答引用真实轮次且证据重合时核对通过', () => {
  const table = buildRoundTable(roundTurns);
  const answer = '你有青霉素过敏[1]，阿莫西林也起过皮疹[1]，不能自行用药[2]。';
  const r = verifyRoundAnswer(answer, table, roundTurns);
  assert.equal(r.ok, true);
  assert.deepEqual(r.markers, [1, 2]);
});

test('引用不存在的轮次编号被检出', () => {
  const table = buildRoundTable(roundTurns);
  const r = verifyRoundAnswer('可以吃[9]。', table, roundTurns);
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, [9]);
});

test('引用了内容对不上的轮次判为 unsupported', () => {
  const table = buildRoundTable(roundTurns);
  // [2] 讲青霉素过敏记录；回答只说天气，没有任何证据词重合
  const r = verifyRoundAnswer('今天天气晴朗适合散步[2]。', table, roundTurns);
  assert.equal(r.ok, false);
  assert.ok(r.unsupported.includes(2));
});

test('打断轮不在轮次表中因而不可被引用', () => {
  const table = buildRoundTable(roundTurns);
  const r = verifyRoundAnswer('按第3轮说的吃阿莫西林[3]。', table, roundTurns);
  assert.ok(r.missing.includes(3));
});
