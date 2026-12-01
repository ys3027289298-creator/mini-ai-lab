// cite 重编号的可复现评测：错位比例扫描、三种重复来源策略的
// 「来源列表重复率 / 正文可读性评分」对照与排序、确定性不变量校验。
// 运行：node cite/bench/renumber-bench.mjs
// 产物：cite/bench/renumber-results.json（纯函数计算，无随机、无时间戳）。

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  buildCitations,
  linkify,
  mismatchRatio,
  auditAlignment,
  renumberCitations,
  compareDuplicatePolicies,
  rankDuplicatePolicies,
  assertCitationConsistency,
  scanMarkers,
  ORDER_OCCURRENCE,
  ORDER_SOURCE,
  DUPLICATE_MERGE,
  DUPLICATE_PER_ENTRY,
  DUPLICATE_MERGE_ANNOTATED,
} from '../src/cite.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

const scenarios = [
  {
    name: 'canonical-drift',
    description: '题面开场：检索 N=5，生成只引 old 1/3/5，丢弃的 2/4 仍占位',
    table: [
      { oldIndex: 1, id: 'c1', source: 'https://a.example/1', text: 'alpha 证据一' },
      { oldIndex: 2, id: 'c2', source: 'https://b.example/2', text: 'beta 生成时丢弃' },
      { oldIndex: 3, id: 'c3', source: 'https://c.example/3', text: 'gamma 关键证据' },
      { oldIndex: 4, id: 'c4', source: 'https://d.example/4', text: 'delta 生成时丢弃' },
      { oldIndex: 5, id: 'c5', source: 'https://e.example/5', text: 'epsilon 补充证据' },
    ],
    answer: '结论见[1]。关键证据是[3]，另有补充[5]。',
    citedIds: ['c1', 'c3', 'c5'],
  },
  {
    name: 'duplicate-heavy',
    description: '同一来源 A 对应 4 个片段、B 对应 2 个；old6 丢弃（N=8,M=7）',
    table: [
      { oldIndex: 1, id: 'd1', source: 'https://src.example/A', text: 'A 片段一' },
      { oldIndex: 2, id: 'd2', source: 'https://src.example/B', text: 'B 片段一' },
      { oldIndex: 3, id: 'd3', source: 'https://src.example/A', text: 'A 片段二' },
      { oldIndex: 4, id: 'd4', source: 'https://src.example/C', text: 'C 片段一' },
      { oldIndex: 5, id: 'd5', source: 'https://src.example/A', text: 'A 片段三' },
      { oldIndex: 6, id: 'd6', source: 'https://src.example/D', text: 'D 生成时丢弃' },
      { oldIndex: 7, id: 'd7', source: 'https://src.example/B', text: 'B 片段二' },
      { oldIndex: 8, id: 'd8', source: 'https://src.example/A', text: 'A 片段四' },
    ],
    answer: '[1] [2] [3] [1] [4] [5] [7] [8]',
  },
  {
    name: 'duplicate-light',
    description: '同一来源 guide 被两个片段引用，标记出现顺序为 1,3,2,4',
    table: [
      { oldIndex: 1, id: 'l1', source: 'https://docs.example/guide', text: '同来源块一' },
      { oldIndex: 2, id: 'l2', source: 'https://blog.example/post', text: '另一来源' },
      { oldIndex: 3, id: 'l3', source: 'https://docs.example/guide', text: '同来源块二' },
      { oldIndex: 4, id: 'l4', source: 'https://wiki.example/x', text: '收尾来源' },
    ],
    answer: '[1] 与 [3] 同源，[2] 不同，[4] 收尾。',
  },
  {
    name: 'source-order-divergence',
    description: '正文出现顺序（z,a,m）与来源码元序（a,m,z）不一致',
    table: [
      { oldIndex: 1, id: 'z1', source: 'https://z.example/z', text: 'z' },
      { oldIndex: 2, id: 'a1', source: 'https://a.example/a', text: 'a' },
      { oldIndex: 3, id: 'm1', source: 'https://m.example/m', text: 'm' },
    ],
    answer: '先谈 z[1]，再谈 a[2]，最后 m[3]。',
  },
  {
    name: 'invalid-marker',
    description: '成稿引用了检索表中不存在的编号 [9]',
    table: [{ oldIndex: 1, id: 'e1', source: 'https://e.example/1', text: '唯一有效片段' }],
    answer: 'see [9] then [1]',
    expectedInvalid: [9],
  },
  {
    name: 'm-far-less-n',
    description: 'N=20 个检索编号，成稿只引 [7] 与 [13]，M=2',
    table: Array.from({ length: 20 }, (_, i) => ({
      oldIndex: i + 1,
      id: `f${i + 1}`,
      source: `https://s.example/${i + 1}`,
      text: `片段 ${i + 1}`,
    })),
    answer: '证据[7]与[13]。',
  },
];

const sweepPairs = [
  [5, 5], [5, 4], [5, 3], [5, 2], [5, 1], [5, 0],
  [10, 10], [10, 8], [10, 5], [10, 2], [10, 0],
  [20, 20], [20, 16], [20, 10], [20, 4], [20, 2],
  [50, 50], [50, 40], [50, 25], [50, 10], [50, 1],
];

function stableCore(r) {
  return JSON.stringify({ answer: r.answer, citations: r.citations, mapping: r.mapping, stats: r.stats });
}

function round4(x) {
  return Math.round(x * 10000) / 10000;
}

const invariantChecks = { deterministicReruns: true, shuffledTableStable: true, allConsistent: true, failures: [] };

const scenarioReports = scenarios.map((s) => {
  const audit = auditAlignment(s.answer, s.table);
  const comparison = compareDuplicatePolicies(s.answer, s.table, { order: ORDER_OCCURRENCE });
  const defaultResult = renumberCitations(s.answer, s.table, {
    order: ORDER_OCCURRENCE,
    duplicates: DUPLICATE_MERGE_ANNOTATED,
  });

  // 确定性：同输入两次
  const again = renumberCitations(s.answer, s.table, { order: ORDER_OCCURRENCE, duplicates: DUPLICATE_MERGE_ANNOTATED });
  if (stableCore(defaultResult) !== stableCore(again)) {
    invariantChecks.deterministicReruns = false;
    invariantChecks.failures.push(`${s.name}: rerun differs`);
  }
  // 确定性：检索表逆序（oldIndex 显式）后映射不变
  const shuffled = renumberCitations(s.answer, [...s.table].reverse(), {
    order: ORDER_OCCURRENCE,
    duplicates: DUPLICATE_MERGE_ANNOTATED,
  });
  if (stableCore(defaultResult) !== stableCore(shuffled)) {
    invariantChecks.shuffledTableStable = false;
    invariantChecks.failures.push(`${s.name}: shuffled table differs`);
  }

  // 一致性：干净场景必须完全对应；非法标记场景只允许已知非法标记报错
  const check = assertCitationConsistency(defaultResult.answer, defaultResult.citations);
  if (s.expectedInvalid) {
    const expected = new Set(s.expectedInvalid);
    const unexpected = check.errors.filter(
      (e) => !(e.code === 'marker_without_citation' && expected.has(e.marker)),
    );
    if (unexpected.length !== 0 || !check.errors.some((e) => e.code === 'marker_without_citation')) {
      invariantChecks.allConsistent = false;
      invariantChecks.failures.push(`${s.name}: invalid-marker handling ${JSON.stringify(check.errors)}`);
    }
  } else if (!check.ok) {
    invariantChecks.allConsistent = false;
    invariantChecks.failures.push(`${s.name}: consistency ${JSON.stringify(check.errors)}`);
  }

  // 题面开场场景的「旧流水线错位」实证
  let naiveDrift = null;
  if (s.citedIds) {
    const naiveCites = buildCitations(s.table, s.citedIds);
    const naiveLinked = linkify(s.answer, naiveCites);
    const oldThree = naiveCites.find((c) => c.index === 3);
    const fixedNewTwo = defaultResult.citations.find((c) => c.index === 2);
    naiveDrift = {
      answerUsesOldMarker: 3,
      intendedId: 'c3',
      naiveListIndex3Id: oldThree?.id ?? null,
      naiveLinkOfOld3: naiveLinked.match(/\[3\]\(([^)]+)\)/)?.[1] ?? null,
      drift: oldThree?.id !== 'c3',
      fixedMappingOld3ToNew: defaultResult.mapping[3] ?? null,
      fixedListAtNewIndex2Id: fixedNewTwo?.id ?? null,
      fixedLinkOfNew2: defaultResult.answer.includes('[2]')
        ? linkify(defaultResult.answer, defaultResult.citations).match(/\[2\]\(([^)]+)\)/)?.[1] ?? null
        : null,
    };
    if (!naiveDrift.drift || naiveDrift.fixedListAtNewIndex2Id !== 'c3') {
      invariantChecks.allConsistent = false;
      invariantChecks.failures.push(`${s.name}: drift demo expectation failed`);
    }
  }

  // 顺序取舍的量化对照（D 场景）：occurrence vs source 的正文首现序列
  let orderTradeoff = null;
  if (s.name === 'source-order-divergence') {
    const occ = renumberCitations(s.answer, s.table, { order: ORDER_OCCURRENCE, duplicates: DUPLICATE_MERGE });
    const src = renumberCitations(s.answer, s.table, { order: ORDER_SOURCE, duplicates: DUPLICATE_MERGE });
    orderTradeoff = {
      occurrenceBodySequence: scanMarkers(occ.answer).map((m) => m.old),
      occurrenceListIds: occ.citations.map((c) => c.id),
      sourceBodySequence: scanMarkers(src.answer).map((m) => m.old),
      sourceListIds: src.citations.map((c) => c.id),
    };
  }

  return {
    name: s.name,
    description: s.description,
    audit: {
      N: audit.N,
      M: audit.M,
      mismatchRatio: round4(audit.mismatchRatio),
      staleOldNumbers: audit.staleOldNumbers,
      invalidMarkers: audit.invalidMarkers,
      drift: audit.drift,
    },
    policies: comparison.rows.map((r) => ({
      policy: r.policy,
      label: r.label,
      listRows: r.listRows,
      uniqueSources: r.uniqueSources,
      listDuplicationRate: round4(r.listDuplicationRate),
      readabilityScore: round4(r.readabilityScore),
    })),
    ranking: comparison.ranking.map((r) => ({ rank: r.rank, policy: r.policy })),
    selectedPolicy: comparison.selected,
    naiveDrift,
    orderTradeoff,
  };
});

// 聚合：只在确实存在同源重复的场景上对三策略取宏观平均
const dupScenarios = scenarioReports.filter((rep) =>
  rep.policies.some((p) => p.policy === DUPLICATE_PER_ENTRY && p.listDuplicationRate > 0),
);
const policyKeys = [DUPLICATE_MERGE, DUPLICATE_PER_ENTRY, DUPLICATE_MERGE_ANNOTATED];
const aggregateRows = policyKeys.map((policy) => {
  const rows = dupScenarios.map((rep) => rep.policies.find((p) => p.policy === policy));
  const avg = (k) => rows.reduce((acc, r) => acc + r[k], 0) / rows.length;
  return {
    policy,
    scenarios: dupScenarios.map((r) => r.name),
    avgListDuplicationRate: round4(avg('listDuplicationRate')),
    avgReadabilityScore: round4(avg('readabilityScore')),
  };
});
const aggregateRanking = rankDuplicatePolicies(aggregateRows)
  .map((r) => ({ rank: r.rank, policy: r.policy, avgListDuplicationRate: r.avgListDuplicationRate, avgReadabilityScore: r.avgReadabilityScore }));
const selectedPolicy = aggregateRanking[0].policy;

const mismatchSweep = sweepPairs.map(([N, M]) => ({ N, M, mismatchRatio: round4(mismatchRatio(N, M)) }));

const report = {
  generatedBy: 'cite/bench/renumber-bench.mjs',
  contract: {
    formula: 'delta = 1 - M/N',
    timingRule: 'numbers are assigned once, after generation, from markers actually present in the answer',
    threeConclusions: {
      timing: 'post_generation',
      orderMapping: 'occurrence | source, chosen by product reading mode and never mixed with relevance re-sort',
      defaultOrder: ORDER_OCCURRENCE,
      duplicateHandling: 'merge | perEntry | mergeAnnotated; ranked by listDuplicationRate asc then readabilityScore desc',
      defaultDuplicatePolicy: selectedPolicy,
      renumberRatioThreshold: 0,
    },
    readabilityRubric: {
      monotonicityWeight: 0.45,
      sourceAlignmentWeight: 0.35,
      adjacencySmoothnessWeight: 0.2,
    },
  },
  mismatchSweep,
  scenarios: scenarioReports,
  aggregatePolicyMetrics: aggregateRows,
  aggregateRanking,
  selectedPolicy,
  invariants: invariantChecks,
};

writeFileSync(path.join(here, 'renumber-results.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');

// 控制台报告
const line = (s) => console.log(s);
line('== cite 重编号评测 ==');
line(`错位比例扫描 δ = 1 - M/N（节选）:`);
for (const row of mismatchSweep.filter((r) => [5, 10, 20].includes(r.N) && [5, 3, 2].includes(r.M))) {
  line(`  N=${String(row.N).padStart(2)} M=${String(row.M).padStart(2)}  δ=${row.mismatchRatio.toFixed(3)}`);
}
line('');
for (const rep of scenarioReports) {
  line(`[${rep.name}] N=${rep.audit.N} M=${rep.audit.M} δ=${rep.audit.mismatchRatio} drift=${rep.audit.drift}`);
  for (const p of rep.policies) {
    line(`  - ${p.policy.padEnd(18)} 列表重复率=${p.listDuplicationRate.toFixed(3)} 可读性=${p.readabilityScore.toFixed(3)} 行=${p.listRows} 源=${p.uniqueSources}`);
  }
  line(`  排名: ${rep.ranking.map((r) => `${r.rank}:${r.policy}`).join(' < ')}  选定=${rep.selectedPolicy}`);
  if (rep.naiveDrift) {
    line(`  旧流水线错位实证: 正文旧[3] 预期 c3，朴素列表第3条=${rep.naiveDrift.naiveListIndex3Id}(${rep.naiveDrift.naiveLinkOfOld3})；重编号后旧3->新${rep.naiveDrift.fixedMappingOld3ToNew}，新第2条=${rep.naiveDrift.fixedListAtNewIndex2Id}(${rep.naiveDrift.fixedLinkOfNew2})`);
  }
  if (rep.orderTradeoff) {
    line(`  顺序取舍: occurrence 正文序列 ${JSON.stringify(rep.orderTradeoff.occurrenceBodySequence)} 列表 ${rep.orderTradeoff.occurrenceListIds.join(',')}`);
    line(`             source     正文序列 ${JSON.stringify(rep.orderTradeoff.sourceBodySequence)} 列表 ${rep.orderTradeoff.sourceListIds.join(',')}`);
  }
}
line('');
line('聚合（同源重复场景）三策略平均指标:');
for (const r of aggregateRanking) {
  line(`  #${r.rank} ${r.policy.padEnd(18)} avgDup=${r.avgListDuplicationRate.toFixed(3)} avgRead=${r.avgReadabilityScore.toFixed(3)}`);
}
line(`选定策略: ${selectedPolicy}`);
line(`不变量: 重跑一致=${invariantChecks.deterministicReruns} 换表序一致=${invariantChecks.shuffledTableStable} 一致性全过=${invariantChecks.allConsistent}`);
if (invariantChecks.failures.length) {
  console.error('不变量失败:\n - ' + invariantChecks.failures.join('\n - '));
  process.exit(1);
}
line('结果已写入 cite/bench/renumber-results.json');
