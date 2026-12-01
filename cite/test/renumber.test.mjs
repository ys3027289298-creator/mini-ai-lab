
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  buildCitations,
  linkify,
  validateMarkers,
  mismatchRatio,
  renumberDecision,
  auditAlignment,
  retrievalTable,
  renumberCitations,
  renumberAnswer,
  assertCitationConsistency,
  listDuplicationRate,
  countUniqueSources,
  bodyReadability,
  renderSourceList,
  compareDuplicatePolicies,
  rankDuplicatePolicies,
  policyOverallScore,
  resolveCitationAnswer,
  scanMarkers,
  ORDER_OCCURRENCE,
  ORDER_SOURCE,
  DUPLICATE_MERGE,
  DUPLICATE_PER_ENTRY,
  DUPLICATE_MERGE_ANNOTATED,
} from '../src/cite.mjs';

// 题面开场的错位场景：检索分配 5 个编号，生成只引用 old 1/3/5，
// old 2/4 的片段被丢弃但旧编号仍占位。
const driftTable = [
  { oldIndex: 1, id: 'c1', source: 'https://a.example/1', text: 'alpha 证据一' },
  { oldIndex: 2, id: 'c2', source: 'https://b.example/2', text: 'beta 生成时丢弃' },
  { oldIndex: 3, id: 'c3', source: 'https://c.example/3', text: 'gamma 关键证据' },
  { oldIndex: 4, id: 'c4', source: 'https://d.example/4', text: 'delta 生成时丢弃' },
  { oldIndex: 5, id: 'c5', source: 'https://e.example/5', text: 'epsilon 补充证据' },
];
const driftAnswer = '结论见[1]。关键证据是[3]，另有补充[5]。';

// 同源重复场景：A 来源对应 4 个被引片段位置，B 对应 2 个；old6 被丢弃。
const dupTable = [
  { oldIndex: 1, id: 'd1', source: 'https://src.example/A', text: 'A 片段一' },
  { oldIndex: 2, id: 'd2', source: 'https://src.example/B', text: 'B 片段一' },
  { oldIndex: 3, id: 'd3', source: 'https://src.example/A', text: 'A 片段二' },
  { oldIndex: 4, id: 'd4', source: 'https://src.example/C', text: 'C 片段一' },
  { oldIndex: 5, id: 'd5', source: 'https://src.example/A', text: 'A 片段三' },
  { oldIndex: 6, id: 'd6', source: 'https://src.example/D', text: 'D 生成时丢弃' },
  { oldIndex: 7, id: 'd7', source: 'https://src.example/B', text: 'B 片段二' },
  { oldIndex: 8, id: 'd8', source: 'https://src.example/A', text: 'A 片段四' },
];
const dupAnswer = '[1] [2] [3] [1] [4] [5] [7] [8]';

test('错位比例公式 δ = 1 - M/N', () => {
  assert.equal(mismatchRatio(5, 3), 0.4);
  assert.equal(mismatchRatio(10, 2), 0.8);
  assert.equal(mismatchRatio(20, 2), 0.9);
  assert.equal(mismatchRatio(4, 4), 0);
  assert.equal(mismatchRatio(0, 0), 0);
  // 容错：M 夹到 [0,N]（负值按 0 计，δ=1）
  assert.equal(mismatchRatio(5, 99), 0);
  assert.equal(mismatchRatio(5, -2), 1);
});

test('重编号决策由 δ 反推触发时机', () => {
  const always = renumberDecision({ N: 5, M: 3 });
  assert.equal(always.timing, 'post_generation');
  assert.equal(always.ratio, 0.4);
  assert.equal(always.renumber, true); // 流水线默认成稿后总是重编号

  const hit = renumberDecision({ N: 5, M: 3, threshold: 0.2, force: false });
  assert.equal(hit.ratioHit, true);
  assert.equal(hit.renumber, true); // δ=0.4 >= 0.2

  const miss = renumberDecision({ N: 10, M: 9, threshold: 0.2, force: false });
  assert.ok(Math.abs(miss.ratio - 0.1) < 1e-12);
  assert.equal(miss.ratioHit, false);
  assert.equal(miss.renumber, false); // δ=0.1 < 0.2，比例门禁不触发
});

test('审计检出被丢编号占位与无效标记', () => {
  const a = auditAlignment(driftAnswer, driftTable);
  assert.equal(a.N, 5);
  assert.equal(a.M, 3);
  assert.ok(Math.abs(a.mismatchRatio - 0.4) < 1e-12);
  assert.deepEqual(a.staleOldNumbers, [2, 4]);
  assert.deepEqual(a.invalidMarkers, []);
  assert.deepEqual(a.usedOldNumbers, [1, 3, 5]);
  assert.equal(a.drift, true);

  const b = auditAlignment('x[9] y[3]', driftTable);
  assert.deepEqual(b.invalidMarkers, [9]);
  assert.deepEqual(b.staleOldNumbers, [1, 2, 4, 5]);
  assert.equal(b.drift, true);
});

test('核心：生成后按出现顺序重编号，正文新号与列表条目严格同映射', () => {
  const r = renumberCitations(driftAnswer, driftTable); // 默认 occurrence + mergeAnnotated
  assert.equal(r.answer, '结论见[1]。关键证据是[2]，另有补充[3]。');
  assert.deepEqual(r.mapping, { 1: 1, 3: 2, 5: 3 });
  assert.deepEqual(r.citations.map((c) => c.index), [1, 2, 3]);
  assert.deepEqual(r.citations.map((c) => c.id), ['c1', 'c3', 'c5']);
  assert.deepEqual(r.stats.staleOldNumbers, [2, 4]);
  assert.equal(r.stats.K, 3);
  assert.ok(Math.abs(r.stats.mismatchRatio - 0.4) < 1e-12);

  assert.equal(assertCitationConsistency(r.answer, r.citations).ok, true);
  assert.equal(validateMarkers(r.answer, r.citations).ok, true);

  // 复用既有 linkify：改写后的 [2] 必须链到原 old[3] 的 c3 来源
  const linked = linkify(r.answer, r.citations);
  assert.ok(linked.includes('[2](https://c.example/3)'));
  assert.ok(linked.includes('[3](https://e.example/5)')); // 原 old[5] 的 c5 成为新 [3]
  assert.ok(!linked.includes('[3](https://c.example/3)')); // c3 已改占新 [2]，不再错占 [3]
});

test('回归刻画：只按被引用子集顺序建表会把旧 [3] 错配到第 3 条', () => {
  // 既有 buildCitations 按 usedIds 位置重新编号 1..M
  const naive = buildCitations(driftTable, ['c1', 'c3', 'c5']);
  assert.deepEqual(naive.map((c) => ({ index: c.index, id: c.id })), [
    { index: 1, id: 'c1' },
    { index: 2, id: 'c3' },
    { index: 3, id: 'c5' },
  ]);
  // 成稿仍用检索旧号 [3]/[5]，linkify 按新表 index 取到第 3 条 c5 —— 正是题面错位；
  // 同时旧 [5] 在只有 3 条的新表里越界（missing=[5]），validateMarkers 会判失败
  const naiveLinked = linkify(driftAnswer, naive);
  assert.ok(naiveLinked.includes('[3](https://e.example/5)'));
  const naiveCheck = validateMarkers(driftAnswer, naive);
  assert.equal(naiveCheck.ok, false);
  assert.deepEqual(naiveCheck.missing, [5]);

  const fixed = renumberAnswer(driftAnswer, driftTable);
  assert.equal(validateMarkers(fixed.answer, fixed.citations).ok, true);
  const fixedLinked = linkify(fixed.answer, fixed.citations);
  assert.ok(fixedLinked.includes('[2](https://c.example/3)'));
  assert.ok(fixedLinked.includes('[3](https://e.example/5)'));
});

test('order=source：按来源顺序编号，列表整齐但正文数字可不连续', () => {
  const table = [
    { oldIndex: 1, id: 'z1', source: 'https://z.example/z' },
    { oldIndex: 2, id: 'a1', source: 'https://a.example/a' },
    { oldIndex: 3, id: 'm1', source: 'https://m.example/m' },
  ];
  const answer = '先谈 z[1]，再谈 a[2]，最后 m[3]。';

  const occ = renumberCitations(answer, table, { order: ORDER_OCCURRENCE });
  assert.deepEqual(occ.citations.map((c) => c.id), ['z1', 'a1', 'm1']);
  assert.equal(occ.answer, answer); // 出现顺序与旧号一致，正文保持 1,2,3

  const src = renumberCitations(answer, table, { order: ORDER_SOURCE });
  assert.deepEqual(src.mapping, { 1: 3, 2: 1, 3: 2 });
  assert.equal(src.answer, '先谈 z[3]，再谈 a[1]，最后 m[2]。');
  assert.deepEqual(src.citations.map((c) => c.id), ['a1', 'm1', 'z1']); // URL 码元序
  assert.deepEqual(scanMarkers(src.answer).map((m) => m.old), [3, 1, 2]); // 正文不连续
  assert.equal(assertCitationConsistency(src.answer, src.citations).ok, true);

  // 显式 sourceOrder 优先于字典序
  const custom = renumberCitations(answer, table, {
    order: ORDER_SOURCE,
    sourceOrder: ['https://m.example/m', 'https://a.example/a', 'https://z.example/z'],
  });
  assert.deepEqual(custom.citations.map((c) => c.id), ['m1', 'a1', 'z1']);
  assert.deepEqual(custom.mapping, { 1: 3, 2: 2, 3: 1 });
  assert.equal(assertCitationConsistency(custom.answer, custom.citations).ok, true);
});

test('非法顺序/重复策略直接报错', () => {
  assert.throws(() => renumberCitations('x[1]', driftTable, { order: 'relevance' }), /未知编号顺序/);
  assert.throws(() => renumberCitations('x[1]', driftTable, { duplicates: 'weird' }), /未知重复来源策略/);
  assert.throws(() => renumberCitations('x[1]', driftTable, { sourceOrder: 'not-array' }), /sourceOrder/);
});

test('重复来源策略 merge：同源所有旧号合并为一个新号', () => {
  const r = renumberCitations(dupAnswer, dupTable, { duplicates: DUPLICATE_MERGE });
  assert.deepEqual(r.mapping, { 1: 1, 2: 2, 3: 1, 4: 3, 5: 1, 7: 2, 8: 1 });
  assert.equal(r.answer, '[1] [2] [1] [1] [3] [1] [2] [1]');
  assert.deepEqual(r.citations.map((c) => c.source), [
    'https://src.example/A',
    'https://src.example/B',
    'https://src.example/C',
  ]);
  assert.equal(r.citations[0].citeCount, 5); // old1 出现 2 次 + old3/5/8 各 1 次
  assert.equal(r.citations[1].citeCount, 2);
  assert.equal(r.citations[2].citeCount, 1);
  assert.equal(r.citations[0].entryCount, 4); // A 来源下 4 个不同片段
  assert.equal(listDuplicationRate(r.citations), 0);
  assert.equal(countUniqueSources(r.citations), 3);
  assert.equal(assertCitationConsistency(r.answer, r.citations).ok, true);
});

test('重复来源策略 perEntry：每个被引片段一个编号，来源列表重复', () => {
  const r = renumberCitations(dupAnswer, dupTable, { duplicates: DUPLICATE_PER_ENTRY });
  assert.deepEqual(r.mapping, { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 7: 6, 8: 7 });
  assert.equal(r.answer, '[1] [2] [3] [1] [4] [5] [6] [7]');
  assert.equal(r.citations.length, 7);
  assert.deepEqual(r.citations.map((c) => c.sourceKey), [
    'src:https://src.example/A', 'src:https://src.example/B', 'src:https://src.example/A',
    'src:https://src.example/C', 'src:https://src.example/A', 'src:https://src.example/B',
    'src:https://src.example/A',
  ]);
  assert.equal(countUniqueSources(r.citations), 3);
  assert.ok(Math.abs(listDuplicationRate(r.citations) - 4 / 7) < 1e-12);
  assert.equal(r.citations[5].id, 'd7');
  assert.equal(assertCitationConsistency(r.answer, r.citations).ok, true);
});

test('重复来源策略 mergeAnnotated：编号同 merge，列表标注引用次数', () => {
  const plain = renumberCitations(dupAnswer, dupTable, { duplicates: DUPLICATE_MERGE });
  const annotated = renumberCitations(dupAnswer, dupTable, { duplicates: DUPLICATE_MERGE_ANNOTATED });
  assert.equal(annotated.answer, plain.answer);
  assert.deepEqual(annotated.mapping, plain.mapping);
  assert.deepEqual(annotated.citations, plain.citations); // 计数在数据里，标注在渲染层
  const md = renderSourceList(annotated.citations, { annotateCount: true });
  assert.ok(md.startsWith('1. [https://src.example/A](https://src.example/A)（引用 5 次）'));
  assert.ok(md.includes('2. [https://src.example/B](https://src.example/B)（引用 2 次）'));
  assert.ok(md.includes('3. [https://src.example/C](https://src.example/C)（引用 1 次）'));
  const plainList = renderSourceList(annotated.citations);
  assert.ok(!plainList.includes('引用'));
});

test('无来源片段不被错误合并', () => {
  const r = renumberCitations('a[1] b[2]', [
    { id: 'x1', text: 'one' },
    { id: 'x2', text: 'two' },
  ], { duplicates: DUPLICATE_MERGE });
  assert.equal(r.citations.length, 2);
  assert.equal(r.citations[0].source, null);
  assert.ok(renderSourceList(r.citations).includes('1. 片段 x1'));
  assert.equal(listDuplicationRate(r.citations), 0);
});

test('三策略指标对照并按两项排序，选定 mergeAnnotated', () => {
  const cmp = compareDuplicatePolicies(dupAnswer, dupTable, { order: ORDER_OCCURRENCE });
  const byPolicy = Object.fromEntries(cmp.rows.map((r) => [r.policy, r]));
  assert.equal(byPolicy[DUPLICATE_MERGE].listDuplicationRate, 0);
  assert.equal(byPolicy[DUPLICATE_MERGE_ANNOTATED].listDuplicationRate, 0);
  assert.ok(Math.abs(byPolicy[DUPLICATE_PER_ENTRY].listDuplicationRate - 4 / 7) < 1e-12);

  // 可读性评分都在 [0,1]，且合并口径（编号-来源一一对应 + 首次出现单调）更高
  for (const row of cmp.rows) {
    assert.ok(row.readabilityScore >= 0 && row.readabilityScore <= 1);
  }
  assert.ok(byPolicy[DUPLICATE_MERGE].readabilityScore > byPolicy[DUPLICATE_PER_ENTRY].readabilityScore);
  assert.equal(
    byPolicy[DUPLICATE_MERGE_ANNOTATED].readabilityScore,
    byPolicy[DUPLICATE_MERGE].readabilityScore,
  );

  assert.equal(cmp.selected, DUPLICATE_MERGE_ANNOTATED);
  assert.deepEqual(cmp.ranking.map((r) => r.policy), [
    DUPLICATE_MERGE_ANNOTATED, DUPLICATE_MERGE, DUPLICATE_PER_ENTRY,
  ]);
  assert.equal(cmp.ranking[0].rank, 1);

  // 加权综合分敏感度方向一致
  const wm = policyOverallScore(byPolicy[DUPLICATE_MERGE]);
  const wp = policyOverallScore(byPolicy[DUPLICATE_PER_ENTRY]);
  assert.ok(wm > wp);

  // 直接对自定义行排名：重复率主导
  const ranked = rankDuplicatePolicies([
    { policy: DUPLICATE_PER_ENTRY, listDuplicationRate: 0.5, readabilityScore: 0.9 },
    { policy: DUPLICATE_MERGE, listDuplicationRate: 0, readabilityScore: 0.5 },
  ]);
  assert.equal(ranked[0].policy, DUPLICATE_MERGE);
});

test('端到端 resolveCitationAnswer 给出审计、对照与带标注列表', () => {
  const out = resolveCitationAnswer(dupAnswer, dupTable);
  assert.equal(out.audit.N, 8);
  assert.equal(out.selectedPolicy, DUPLICATE_MERGE_ANNOTATED);
  assert.equal(out.policy, DUPLICATE_MERGE_ANNOTATED);
  assert.ok(out.sourceListMarkdown.includes('（引用 5 次）'));
  assert.equal(assertCitationConsistency(out.result.answer, out.result.citations).ok, true);
});

test('确定性：同一回答渲染两次映射完全相同', () => {
  const combos = [
    { order: ORDER_OCCURRENCE, duplicates: DUPLICATE_MERGE },
    { order: ORDER_OCCURRENCE, duplicates: DUPLICATE_PER_ENTRY },
    { order: ORDER_SOURCE, duplicates: DUPLICATE_MERGE_ANNOTATED },
  ];
  for (const opts of combos) {
    const a = renumberCitations(dupAnswer, dupTable, opts);
    const b = renumberCitations(dupAnswer, dupTable, opts);
    assert.deepEqual(
      { answer: a.answer, citations: a.citations, mapping: a.mapping, stats: a.stats },
      { answer: b.answer, citations: b.citations, mapping: b.mapping, stats: b.stats },
    );
  }
  const e2eA = resolveCitationAnswer(driftAnswer, driftTable);
  const e2eB = resolveCitationAnswer(driftAnswer, driftTable);
  assert.deepEqual(e2eA.comparison, e2eB.comparison);
});

test('确定性：检索表数组换遍历顺序（oldIndex 显式）映射不变', () => {
  const shuffled = [
    dupTable[7], dupTable[0], dupTable[5], dupTable[2],
    dupTable[4], dupTable[1], dupTable[6], dupTable[3],
  ];
  for (const duplicates of [DUPLICATE_MERGE, DUPLICATE_PER_ENTRY, DUPLICATE_MERGE_ANNOTATED]) {
    const a = renumberCitations(dupAnswer, dupTable, { duplicates });
    const b = renumberCitations(dupAnswer, shuffled, { duplicates });
    assert.equal(b.answer, a.answer);
    assert.deepEqual(b.mapping, a.mapping);
    assert.deepEqual(b.citations, a.citations);
  }
});

test('未知标记原样保留并被一致性检查报出', () => {
  const r = renumberCitations('see [9] then [3]', driftTable);
  assert.ok(r.answer.includes('[9]'));
  assert.ok(r.answer.includes('[1]')); // old3 是唯一有效引用，按出现顺序成为新 1
  assert.equal(r.answer.replace('[9]', '').includes('[1]'), true);
  assert.deepEqual(r.stats.invalidMarkers, [9]);
  const check = assertCitationConsistency(r.answer, r.citations);
  assert.equal(check.ok, false);
  assert.ok(check.errors.some((e) => e.code === 'marker_without_citation' && e.marker === 9));
});

test('空回答、无标记、空检索表的边界', () => {
  const noMarkers = renumberCitations('plain text without markers', driftTable);
  assert.equal(noMarkers.answer, 'plain text without markers');
  assert.deepEqual(noMarkers.citations, []);
  assert.deepEqual(noMarkers.mapping, {});
  assert.equal(noMarkers.stats.M, 0);
  assert.equal(noMarkers.stats.mismatchRatio, 1); // N=5,M=0 => δ=1
  assert.equal(assertCitationConsistency(noMarkers.answer, noMarkers.citations).ok, true);

  const noTable = renumberCitations('x[1]', []);
  assert.equal(noTable.answer, 'x[1]'); // 无检索表，标记视为未知原样保留
  assert.deepEqual(noTable.citations, []);
  assert.deepEqual(noTable.stats.invalidMarkers, [1]);

  assert.equal(renumberCitations('', driftTable).answer, '');
});

test('retrievalTable 兼容既有 {id,source,text} chunk 形状', () => {
  const t = retrievalTable([{ id: 'c1', source: 'https://a/1', text: 'hello world' }]);
  assert.equal(t[0].oldIndex, 1);
  assert.equal(t[0].snippet, 'hello world');
  const explicit = retrievalTable([{ id: 'c9', oldIndex: 7, text: 'x' }]);
  assert.equal(explicit[0].oldIndex, 7);
});

test('编号顺序不受相关度分数影响（选定顺序后不混排）', () => {
  const table = [
    { oldIndex: 1, id: 'hi-score-z', source: 'https://z.example/a', text: 'x', score: 100 },
    { oldIndex: 2, id: 'lo-score-a', source: 'https://a.example/b', text: 'y', score: 1 },
  ];
  const answer = '[1] [2]';
  const occ = renumberCitations(answer, table, { order: ORDER_OCCURRENCE });
  assert.deepEqual(occ.citations.map((c) => c.id), ['hi-score-z', 'lo-score-a']); // 出现顺序
  const src = renumberCitations(answer, table, { order: ORDER_SOURCE });
  assert.deepEqual(src.citations.map((c) => c.id), ['lo-score-a', 'hi-score-z']); // 来源码元序
  // 两种结果都不是相关度降序（那样会是 [hi-score-z, lo-score-a] 且按分数排）
  assert.notDeepEqual(src.citations.map((c) => c.id), ['hi-score-z', 'lo-score-a']);
  assert.equal(assertCitationConsistency(occ.answer, occ.citations).ok, true);
  assert.equal(assertCitationConsistency(src.answer, src.citations).ok, true);
});

test('可读性评分函数对空列表返回 1 且取值有界', () => {
  assert.equal(bodyReadability('plain', []), 1);
  const r = renumberCitations(dupAnswer, dupTable);
  const s = bodyReadability(r.answer, r.citations);
  assert.ok(s > 0 && s <= 1);
});

test('bench 脚本可复现且产物满足全部不变量契约', () => {
  const benchPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bench', 'renumber-bench.mjs');
  const stdout = execFileSync(process.execPath, [benchPath], { encoding: 'utf8' });
  assert.ok(stdout.includes('重编号'));
  const jsonPath = path.join(path.dirname(benchPath), 'renumber-results.json');
  const report = JSON.parse(readFileSync(jsonPath, 'utf8'));
  assert.equal(report.selectedPolicy, DUPLICATE_MERGE_ANNOTATED);
  assert.equal(report.contract.formula, 'delta = 1 - M/N');
  assert.equal(report.contract.threeConclusions.timing, 'post_generation');
  assert.equal(report.invariants.deterministicReruns, true);
  assert.equal(report.invariants.shuffledTableStable, true);
  assert.equal(report.invariants.allConsistent, true);
  // 错位扫描表与公式一致
  const row = report.mismatchSweep.find((x) => x.N === 5 && x.M === 3);
  assert.ok(row && Math.abs(row.mismatchRatio - 0.4) < 1e-12);
});
