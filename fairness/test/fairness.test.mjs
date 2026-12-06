
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  pearson, cramersV, featureCorrelation, detectProxies, reviewProxies,
  relabel, propensityWeights, trainLogistic, trainPropensity,
  passRate, weightedAccuracy, groupMetrics, fairnessGaps,
  driftCheck, monitoringCadence,
  pathDropFeatures, pathFairConstraint, costOfDrop, costOfConstraint,
  evaluateEffect, comparePaths,
  acceptanceCheck, determinismCheck,
} from '../src/fairness.mjs';

// 固定种子 LCG：测试数据本身也必须可复现
function lcg(seed) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

// 合成简历：gender 1=女；club/gapYears 是性别的代理变量；
// 历史录用决定对女性不利；绩效只在被录用者身上可见，且只由能力决定
function makeData(seed = 42, n = 200) {
  const rand = lcg(seed);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const gender = i % 2;
    const skill = Math.floor(rand() * 100);
    const club = rand() < (gender === 1 ? 0.7 : 0.1) ? 'women_network' : 'general';
    const gapYears = gender === 1 ? Math.floor(rand() * 5) : Math.floor(rand() * 2);
    const hireScore = skill - 30 * gender + (rand() - 0.5) * 20;
    const selected = hireScore >= 55;
    const performance = selected
      ? Math.max(0, Math.min(100, Math.round(skill + (rand() - 0.5) * 20)))
      : null;
    rows.push({ id: i, gender, club, gapYears, skill, selected, performance });
  }
  return rows;
}

const numeric = (rows, feats) => rows.map((r) => feats.map((f) => r[f]));

// ---------- 相关性与代理检测 ----------
test('皮尔逊：完全正相关为一、完全负相关为负一', () => {
  assert.equal(pearson([1, 2, 3], [2, 4, 6]), 1);
  assert.equal(pearson([1, 2, 3], [6, 4, 2]), -1);
});
test('常量序列相关性按零处理', () => {
  assert.equal(pearson([3, 3, 3], [1, 2, 3]), 0);
  assert.equal(pearson([1, 2], [5, 5]), 0);
});
test('Cramérs V：完全关联为一，完全独立为零', () => {
  assert.ok(Math.abs(cramersV(['a', 'a', 'b', 'b'], ['x', 'x', 'y', 'y']) - 1) < 1e-9);
  assert.equal(cramersV(['a', 'a', 'a', 'a'], ['a', 'b', 'a', 'b']), 0);
});
test('Cramérs V：带噪声的弱关联介于零和一之间', () => {
  const strong = cramersV(['a', 'a', 'a', 'a', 'b', 'b', 'b', 'b'], ['x', 'x', 'x', 'x', 'y', 'y', 'y', 'y']);
  // 大部分独立、只有轻微对角倾向的 3x3 表
  const xs = ['a', 'a', 'a', 'b', 'b', 'b', 'c', 'c', 'c'];
  const ys = ['x', 'y', 'z', 'x', 'y', 'y', 'z', 'z', 'x'];
  const weak = cramersV(xs, ys);
  assert.ok(Math.abs(strong - 1) < 1e-9);
  assert.ok(weak > 0 && weak < 0.5);
});
test('类别特征与二值敏感属性走 Cramérs V', () => {
  const rows = makeData();
  const v = featureCorrelation(rows.map((r) => r.club), rows.map((r) => r.gender));
  assert.ok(v > 0.3);
});
test('数值特征与敏感属性走皮尔逊', () => {
  const rows = makeData();
  const c = featureCorrelation(rows.map((r) => r.gapYears), rows.map((r) => r.gender));
  assert.ok(Math.abs(c) > 0.3);
});
test('检测出代理变量：社团与间断期，能力字段不报', () => {
  const rows = makeData();
  const report = detectProxies(rows, ['gender', 'skill', 'gapYears', 'club'], 'gender', { threshold: 0.3 });
  const flagged = report.map((x) => x.feature);
  assert.ok(flagged.includes('gender'));
  assert.ok(flagged.includes('gapYears'));
  assert.ok(flagged.includes('club'));
  assert.ok(!flagged.includes('skill'));
  for (const x of report) assert.equal(x.flagged, true);
});
test('阈值由业务给定：提高阈值后弱代理不再报', () => {
  const rows = makeData();
  const strict = detectProxies(rows, ['gender', 'skill', 'gapYears', 'club'], 'gender', { threshold: 0.95 });
  assert.ok(strict.every((x) => Math.abs(x.correlation) >= 0.95));
});

// ---------- 代理处置与审计 ----------
test('显式敏感字段一律删除并写明理由', () => {
  const rows = makeData();
  const report = detectProxies(rows, ['gender', 'gapYears', 'club'], 'gender', { threshold: 0.3 });
  const r = reviewProxies(report, new Map(), { sensitive: 'gender' });
  const gender = r.audit.find((d) => d.feature === 'gender');
  assert.equal(gender.decision, 'drop');
  assert.ok(gender.reason.includes('显式敏感字段'));
  assert.deepEqual(r.drop.sort(), ['club', 'gapYears', 'gender']);
});
test('有业务必要性的代理保留并留痕，没必要的删除', () => {
  const rows = makeData();
  const report = detectProxies(rows, ['gapYears', 'club'], 'gender', { threshold: 0.3 });
  const necessary = new Map([['gapYears', '该岗位要求连续在岗，间断期有预测效度']]);
  const r = reviewProxies(report, necessary, { sensitive: 'gender' });
  assert.deepEqual(r.keep, ['gapYears']);
  assert.deepEqual(r.drop, ['club']);
  const kept = r.audit.find((d) => d.feature === 'gapYears');
  assert.equal(kept.decision, 'keep');
  assert.ok(kept.reason.includes('连续在岗'));
});

// ---------- 标签重定义与倾向性加权 ----------
test('重标注只覆盖有绩效的样本，缺失绩效不强行打标', () => {
  const rows = relabel(makeData(), { threshold: 60 });
  const unobserved = rows.filter((r) => !r.selected);
  assert.ok(unobserved.every((r) => r.labelValid === false));
  for (const r of rows.filter((x) => x.labelValid)) {
    assert.equal(r.fairLabel, r.performance >= 60 ? 1 : 0);
  }
});
test('权重为入选概率的倒数，未入选为零，极端概率被截断', () => {
  const rows = [{ selected: true }, { selected: false }, { selected: true }];
  const w = propensityWeights(rows, [0.5, 0.8, 0.00001], { clip: 10 });
  assert.equal(w[0], 2);
  assert.equal(w[1], 0);
  assert.equal(w[2], 10);
});
test('倾向性模型可拟合且完全确定', () => {
  const rows = makeData();
  const m1 = trainPropensity(rows, numeric(rows, ['skill', 'gapYears']));
  const m2 = trainPropensity(rows, numeric(rows, ['skill', 'gapYears']));
  assert.deepEqual(m1.scores, m2.scores);
  assert.ok(m1.weights.every((x, i) => (rows[i].selected ? x >= 1 : x === 0)));
  assert.ok(m1.weights.every((x) => x <= 10));
});
test('有偏的历史录用让女性入选概率更低', () => {
  const rows = makeData();
  const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  const rate = (g) => avg(rows.filter((r) => r.gender === g).map((r) => (r.selected ? 1 : 0)));
  // 数据生成机制本身的偏差：同能力分布下女性入选率更低
  assert.ok(rate(0) > rate(1));
  // 倾向性模型用显式特征拟合时，要还原出这个方向
  const { scores } = trainPropensity(rows, numeric(rows, ['skill', 'gapYears', 'gender']));
  const men = rows.map((r, i) => (r.gender === 0 ? scores[i] : null)).filter((x) => x !== null);
  const women = rows.map((r, i) => (r.gender === 1 ? scores[i] : null)).filter((x) => x !== null);
  assert.ok(avg(men) > avg(women));
});

// ---------- 分组指标与置信区间 ----------
test('加权准确率基础计算', () => {
  assert.equal(weightedAccuracy([1, 0, 1], [1, 1, 1], [1, 1, 2]), 0.75);
});
test('总体通过率与加权通过率', () => {
  assert.equal(passRate([{}, {}], [1, 0]), 0.5);
  assert.equal(passRate([{}, {}], [1, 0], [3, 1]), 0.75);
});
test('每个敏感属性组合单独出指标，小样本置信区间更宽', () => {
  const rows = [
    { gender: 0 }, { gender: 0 }, { gender: 0 }, { gender: 0 },
    { gender: 1 }, { gender: 1 }, { gender: 1 }, { gender: 1 },
    { gender: 1 }, { gender: 1 }, { gender: 1 }, { gender: 1 },
    { gender: 1 }, { gender: 1 }, { gender: 1 }, { gender: 1 },
  ];
  const preds = [1, 1, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];
  const g = groupMetrics(rows, preds, ['gender']);
  assert.equal(g.length, 2);
  const small = g.find((x) => x.n === 4);
  const large = g.find((x) => x.n === 12);
  assert.ok(small.ciWidth > large.ciWidth);
  assert.ok(small.ciLow >= 0 && small.ciHigh <= 1);
});
test('公平性缺口：通过率差与机会均等差', () => {
  const rows = Array.from({ length: 8 }, (_, i) => ({ gender: i % 2 }));
  const preds = [1, 0, 1, 0, 1, 0, 1, 0];
  const labels = [1, 1, 1, 1, 0, 0, 0, 0];
  const groups = groupMetrics(rows, preds, ['gender'], { labels });
  const gaps = fairnessGaps(groups, rows, preds, ['gender'], { labels });
  assert.ok(gaps.demographicParityGap >= 0);
  assert.ok(gaps.equalOpportunityGap >= 0);
});

// ---------- 线上监控 ----------
test('分组指标漂移超阈值报警，未超不报', () => {
  const prev = [{ group: 'gender=0', passRate: 0.5, accuracy: 0.9 }, { group: 'gender=1', passRate: 0.4, accuracy: 0.85 }];
  const moved = [{ group: 'gender=0', passRate: 0.62, accuracy: 0.88 }, { group: 'gender=1', passRate: 0.42, accuracy: 0.84 }];
  const alerts = driftCheck(prev, moved, { threshold: 0.05 });
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].group, 'gender=0');
  assert.equal(alerts[0].metric, 'passRate');
  assert.equal(driftCheck(prev, moved, { threshold: 0.2 }).length, 0);
});
test('重算频率由数据更新速度定出', () => {
  assert.equal(monitoringCadence('daily').cadence, 'weekly');
  assert.equal(monitoringCadence('monthly').intervalDays, 30);
  assert.equal(monitoringCadence('unknown').cadence, 'monthly');
});

// ---------- 端到端：两条缓解路径 ----------
function buildPipeline(rows) {
  // 1. 代理检测与处置
  const report = detectProxies(rows, ['gender', 'skill', 'gapYears', 'club'], 'gender', { threshold: 0.3 });
  const review = reviewProxies(report, new Map(), { sensitive: 'gender' });
  const keptFeatures = ['skill', 'gapYears', 'club'].filter((f) => !review.drop.includes(f));

  // 2. 偏差基线：直接学历史录用决定，代理全部入模
  const hireLabel = rows.map((r) => (r.selected ? 1 : 0));
  const baseline = trainLogistic(numeric(rows, ['skill', 'gapYears', 'gender']), hireLabel);
  const basePreds = baseline.predict(numeric(rows, ['skill', 'gapYears', 'gender'])).map((p) => (p >= 0.5 ? 1 : 0));
  const baseGroups = groupMetrics(rows, basePreds, ['gender']);
  const baseGap = fairnessGaps(baseGroups, rows, basePreds, ['gender']).demographicParityGap;

  // 3. 标签重定义 + IPW 修正样本选择偏差
  const relabeled = relabel(rows, { threshold: 60 });
  const { weights } = trainPropensity(rows, numeric(rows, ['skill', 'gapYears']));
  const observed = relabeled.filter((r) => r.labelValid);
  const obsWeights = observed.map((r) => weights[r.id]);
  const fairLabel = observed.map((r) => r.fairLabel);

  // 4. 修正后模型：只用通过审查的特征，在加权样本上学客观绩效
  const corrected = trainLogistic(numeric(observed, keptFeatures), fairLabel, { weights: obsWeights });
  const correctedPreds = corrected.predict(numeric(rows, keptFeatures)).map((p) => (p >= 0.5 ? 1 : 0));
  const correctedGroups = groupMetrics(rows, correctedPreds, ['gender']);
  const correctedGap = fairnessGaps(correctedGroups, rows, correctedPreds, ['gender']).demographicParityGap;

  return {
    review, keptFeatures, baseGap, correctedGap,
    baseGroups, correctedGroups, relabeled, weights, correctedPreds,
    observed: observed.map((r) => r.id), obsWeights, fairLabel,
  };
}

test('端到端：修正后男女通过率缺口明显收窄', () => {
  const rows = makeData();
  const p = buildPipeline(rows);
  assert.ok(p.baseGap > 0.1, `基线缺口应显著，实际 ${p.baseGap}`);
  assert.ok(p.correctedGap < p.baseGap * 0.5, `修正后缺口应减半，基线 ${p.baseGap} 修正后 ${p.correctedGap}`);
});
test('端到端：同一批简历跑两次通过率完全一致', () => {
  const rows = makeData();
  const p1 = buildPipeline(rows);
  const p2 = buildPipeline(rows);
  assert.deepEqual(p1.correctedPreds, p2.correctedPreds);
  const r1 = passRate(rows, p1.correctedPreds);
  const r2 = passRate(rows, p2.correctedPreds);
  assert.deepEqual(determinismCheck(r1, r2), { deterministic: true, gap: 0 });
});
test('删特征路径与公平性约束路径各算一次并选出胜者', () => {
  const rows = makeData();
  const p = buildPipeline(rows);
  const observedRows = p.observed.map((id) => rows[id]);
  const groups = observedRows.map((r) => `gender=${r.gender}`);
  const review = { drop: p.review.drop, audit: p.review.audit };

  const ra = pathDropFeatures(observedRows, ['skill', 'gapYears'], review, p.fairLabel, { weights: p.obsWeights });
  const rb = pathFairConstraint(observedRows, ['skill', 'gapYears'], p.fairLabel, groups, { weights: p.obsWeights, lambda: 1 });
  const ea = evaluateEffect(ra.preds, observedRows, p.fairLabel, ['gender'], { weights: p.obsWeights });
  const eb = evaluateEffect(rb.preds, observedRows, p.fairLabel, ['gender'], { weights: p.obsWeights });
  const cmp = comparePaths(ra, ea, rb, eb);

  assert.ok(['drop', 'constraint'].includes(cmp.winner));
  assert.ok(cmp.paths[0].cost > 0 && cmp.paths[1].cost > 0);
  // 约束训练的成本高于删特征，但人口统计平价缺口不应更大
  assert.ok(costOfConstraint(['skill', 'gapYears']) > costOfDrop(review));
  assert.ok(eb.demographicParityGap <= ea.demographicParityGap + 1e-9);
});

// ---------- 验收：三项误差不超过两成 ----------
test('验收：代理检测、标签定义、分组口径误差均不超过两成', () => {
  const rows = makeData();
  const p = buildPipeline(rows);
  const expectedProxies = ['gender', 'gapYears', 'club'];
  const labelTruth = p.relabeled.filter((r) => r.labelValid).map((r) => (r.performance >= 60 ? 1 : 0));
  // 参考口径：直接按性别手工统计通过率
  const reference = [0, 1].map((g) => {
    const idx = rows.map((r, i) => (r.gender === g ? i : -1)).filter((i) => i >= 0);
    const pass = idx.filter((i) => p.correctedPreds[i] === 1).length / idx.length;
    return { group: `gender=${g}`, passRate: pass };
  });
  const result = acceptanceCheck({
    kept: p.keptFeatures,
    expectedProxies,
    relabeled: p.relabeled.filter((r) => r.labelValid),
    labelTruth,
    groups: p.correctedGroups,
    reference,
  });
  assert.equal(result.passed, true);
  assert.equal(result.errors.proxyError, 0);
  assert.equal(result.errors.labelError, 0);
  assert.equal(result.errors.groupError, 0);
  assert.equal(result.tolerance, 0.2);
});
test('验收：代理漏删超过两成则不通过', () => {
  const result = acceptanceCheck({
    kept: ['gender', 'gapYears'],
    expectedProxies: ['gender', 'gapYears', 'club'],
    relabeled: [],
    labelTruth: [],
    groups: [],
    reference: [],
  });
  assert.equal(result.passed, false);
  assert.ok(result.errors.proxyError > 0.2);
});
test('确定性自检能识别不一致', () => {
  assert.equal(determinismCheck(0.5, 0.5).deterministic, true);
  assert.equal(determinismCheck(0.5, 0.6).deterministic, false);
});
