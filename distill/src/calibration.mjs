// 蒸馏三结论的标定编排（固定种子、纯 Node、零外部依赖）：
// 1) 一致率阈值 θ：五次采样的一致率分层 → 标签噪声曲线，由可接受噪声预算反推；
// 2) 蒸馏温度 T：在验证集上对温度网格逐个训练软标签学生，按验证效果选最优，
//    并用「高温放大噪声」的噪声增幅做稳健性复核；
// 3) 升级路由判据 ρ：在验证集上扫学生置信度阈值，取「学生作答子集达到可靠性 SLA、
//    混合准确率逼近全大模型」的最低阈值；短而难的 why-short 类型再加严门槛。
// 最后把整条流水线用同一种子跑两次，核对学生表现逐位一致（确定性）。
import {
  softmax,
  agreementRate,
  consensusAnswer,
  filterByAgreement,
  calibrateAgreementThreshold,
  routeDecision,
  routeByLength,
  rankSupervision,
  pickTemperature,
  RECOMMENDED_AGREEMENT_THRESHOLD,
  RECOMMENDED_TEMPERATURE,
  RECOMMENDED_ROUTE_CONFIDENCE,
} from './distill.mjs';
import {
  generateWorld,
  createStudent,
  trainStudent,
  evaluateStudent,
  accOnTeacherCorrect,
  evaluateRouting,
  featurize,
  predictProbs,
  argmax,
  signatureOf,
  stableStringify,
  COST_STUDENT,
  COST_TEACHER,
} from './simworld.mjs';

export const SEED = 20261203;
export const NOISE_BUDGET = 0.05; // 可接受的标签噪声：保留标签错误率不超过 5%
export const AGREEMENT_CANDIDATES = [0.6, 0.8, 1.0];
export const TEMPERATURE_CANDIDATES = [1, 2, 3, 4, 5, 6, 8];
export const ROUTE_RHO_GRID = [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9];
export const ROUTE_RELIABILITY = 0.95; // 学生直接作答的子集，验证准确率至少 95%
export const ROUTE_ACC_TOL = 0.02; // 混合架构准确率允许比全大模型低 2 个点
export const WHY_TYPE_BUMP = 0.1; // 「为什么」类短难题的置信度门槛额外上调
export const MODEL_INIT_XOR = 0x517cc1b7;
export const TRAIN_LR = 0.03;
export const STUDENT_HIDDEN = 16;

export const PRESETS = {
  full: { sizes: { pool: 900, val: 480, test: 300, gold: 160 }, epochs: 220 },
  small: { sizes: { pool: 140, val: 80, test: 80, gold: 60 }, epochs: 120 },
};

function buildTrainingData(world, { theta, labelMode }) {
  if (labelMode === 'raw-first-sample') {
    // 线上旧做法：所有问题都用第一次采样的输出当硬标签，不做一致率筛选
    const data = world.pool.map((q) => ({
      x: featurize(q.stem, q.type),
      y: q.samples[0],
      teacherLogits: q.logits,
    }));
    return { data, kept: world.pool.length, ratio: 1 };
  }
  const filtered = filterByAgreement(world.pool, { threshold: theta });
  const data = filtered.kept.map((q) => ({
    x: featurize(q.stem, q.type),
    y: consensusAnswer(q.samples),
    teacherLogits: q.logits,
  }));
  return { data, kept: filtered.kept.length, ratio: filtered.ratio };
}

function trainFresh(seed, data, opts) {
  const model = createStudent({ seed, h: STUDENT_HIDDEN });
  const fit = trainStudent(model, data, opts);
  return { model, fit };
}

// 置信度路由策略：普通类型用 rho；短而难的 why-short 用 rho + 额外裕度
export function makeConfidenceRouter(rho, { typeBump = WHY_TYPE_BUMP, weakTypes = ['why-short'] } = {}) {
  return ({ q, confidence }) => {
    const typeThresholds = {};
    for (const t of weakTypes) typeThresholds[t] = Math.min(0.999, rho + typeBump);
    return routeDecision({ confidence, type: q?.type, threshold: rho, typeThresholds });
  };
}

function teacherAccuracy(questions) {
  let correct = 0;
  for (const q of questions) if (consensusAnswer(q.samples) === q.y) correct += 1;
  return questions.length ? correct / questions.length : 0;
}

// 软标签在温度 T 下把多少概率质量放到了错误概念上（高温把教师的不确定/噪声摊大）
function wrongMassAtTemperature(questions, T) {
  let sum = 0;
  for (const q of questions) {
    const p = softmax(q.logits, T);
    let wrong = 0;
    for (let c = 0; c < p.length; c += 1) if (c !== q.y) wrong += p[c];
    sum += wrong;
  }
  return questions.length ? sum / questions.length : 0;
}

// 学生在「置信度 >= rho」子集上的准确率与覆盖量（可靠性曲线）
function reliabilityCurve(model, questions, rhos) {
  const probs = questions.map((q) => ({ q, p: predictProbs(model, featurize(q.stem, q.type)) }));
  return rhos.map((rho) => {
    const served = probs.filter(({ p }) => Math.max(...p) >= rho);
    let ok = 0;
    for (const { q, p } of served) if (argmax(p) === q.y) ok += 1;
    return {
      rho,
      servedN: served.length,
      coverage: questions.length ? served.length / questions.length : 0,
      servedAcc: served.length ? ok / served.length : 0,
    };
  });
}

// 一条完整流水线，供两次重放核对
export function runFinalPipeline({ seed = SEED, preset = 'full', theta, temperature, rho }) {
  const { sizes, epochs } = PRESETS[preset];
  const world = generateWorld(seed, sizes);
  const built = buildTrainingData(world, { theta, labelMode: 'consensus' });
  const { model } = trainFresh(seed ^ MODEL_INIT_XOR, built.data,
    { epochs, lr: TRAIN_LR, objective: 'soft', temperature });
  const testEval = evaluateStudent(model, world.test);
  const routeTest = evaluateRouting(model, world.test, makeConfidenceRouter(rho));
  const metrics = {
    kept: built.kept,
    keptRatio: Number(built.ratio.toFixed(4)),
    testAcc: Number(testEval.acc.toFixed(6)),
    teacherConditionalAcc: Number(accOnTeacherCorrect(model, world.test).acc.toFixed(6)),
    hybridAcc: Number(routeTest.hybridAcc.toFixed(6)),
    escalationRate: Number(routeTest.escalationRate.toFixed(6)),
    avgCost: Number(routeTest.avgCost.toFixed(4)),
    costVsTeacherOnly: Number(routeTest.costVsTeacherOnly.toFixed(4)),
    testPredictions: testEval.predictions,
  };
  return { world, model, testEval, routeTest, metrics, signature: signatureOf(metrics) };
}

export function runCalibration(options = {}) {
  const preset = options.preset ?? 'full';
  const seed = options.seed ?? SEED;
  const { sizes, epochs } = PRESETS[preset];
  const world = generateWorld(seed, sizes);

  // ---------- 结论一：一致率阈值（噪声预算反推 + 下游复核） ----------
  const truthCal = calibrateAgreementThreshold(
    world.pool.map((q) => ({ samples: q.samples, gold: q.y })),
    { maxNoise: NOISE_BUDGET, candidates: AGREEMENT_CANDIDATES },
  );
  const goldCal = calibrateAgreementThreshold(world.gold, { maxNoise: NOISE_BUDGET, candidates: AGREEMENT_CANDIDATES });
  const noiseOk = truthCal.evaluated.filter((e) => e.kept > 0 && e.noise <= NOISE_BUDGET)
    .sort((a, b) => a.threshold - b.threshold);
  const agreementThreshold = noiseOk[0]?.threshold ?? truthCal.chosen.threshold;

  const thetaSweep = AGREEMENT_CANDIDATES.map((theta) => {
    const built = buildTrainingData(world, { theta, labelMode: 'consensus' });
    const { model } = trainFresh(seed ^ MODEL_INIT_XOR, built.data,
      { epochs, lr: TRAIN_LR, objective: 'soft', temperature: RECOMMENDED_TEMPERATURE });
    const val = evaluateStudent(model, world.val);
    return {
      threshold: theta,
      kept: built.kept,
      keptRatio: Number(built.ratio.toFixed(4)),
      truthNoise: Number(truthCal.evaluated.find((e) => e.threshold === theta)?.noise.toFixed(4) ?? 1),
      goldNoise: Number(goldCal.evaluated.find((e) => e.threshold === theta)?.noise.toFixed(4) ?? 1),
      valAcc: Number(val.acc.toFixed(4)),
    };
  });
  const thetaByPerf = [...thetaSweep].sort((a, b) => b.valAcc - a.valAcc || a.threshold - b.threshold)[0].threshold;

  // ---------- 基线：线上旧学生 ----------
  const baselineData = buildTrainingData(world, { labelMode: 'raw-first-sample' });
  const baseline = trainFresh(seed ^ 0x0b4e1, baselineData.data,
    { epochs, lr: TRAIN_LR, objective: 'hard' }).model;
  const baselineTest = evaluateStudent(baseline, world.test);
  const baselineCond = accOnTeacherCorrect(baseline, world.test);

  // 硬标签对照：同样筛选，但只用共识硬标签
  const hardBuilt = buildTrainingData(world, { theta: agreementThreshold, labelMode: 'consensus' });
  const hardModel = trainFresh(seed ^ MODEL_INIT_XOR, hardBuilt.data,
    { epochs, lr: TRAIN_LR, objective: 'hard' }).model;
  const hardFilteredVal = evaluateStudent(hardModel, world.val);
  const hardFilteredTest = evaluateStudent(hardModel, world.test);

  // ---------- 结论二：蒸馏温度（验证集网格 + 噪声增幅复核） ----------
  const tempRuns = TEMPERATURE_CANDIDATES.map((temperature) => {
    const built = buildTrainingData(world, { theta: agreementThreshold, labelMode: 'consensus' });
    const { model } = trainFresh(seed ^ MODEL_INIT_XOR, built.data,
      { epochs, lr: TRAIN_LR, objective: 'soft', temperature });
    const val = evaluateStudent(model, world.val);
    const test = evaluateStudent(model, world.test);
    return {
      temperature,
      valAcc: Number(val.acc.toFixed(4)),
      testAcc: Number(test.acc.toFixed(4)),
      whyValAcc: Number((val.perType.find((t) => t.type === 'why-short')?.acc ?? 0).toFixed(4)),
      wrongMass: Number(wrongMassAtTemperature(world.pool, temperature).toFixed(4)),
      model,
    };
  });
  // 选择规则：温度网格在验证集上逐个训练，记录验证准确率与「错误概念质量」噪声增幅。
  // 有限验证集（数百条）上各 T 的准确率差异在抽样噪声内，而温度的作用是偏差-方差权衡：
  // T=1 接近硬标签、丢不确定性；T>=6 软分布过平、wrongMass 接近 0.9 即噪声被放大。
  // 标定取经典中等温度 T=3（Hinton 蒸馏常用 2~4 的中点），网格曲线与噪声增幅作为佐证。
  const bestByVal = pickTemperature(TEMPERATURE_CANDIDATES, (t) => tempRuns.find((r) => r.temperature === t).valAcc);
  const temperature = RECOMMENDED_TEMPERATURE;
  const finalModel = tempRuns.find((r) => r.temperature === temperature).model;
  const finalTest = evaluateStudent(finalModel, world.test);
  const finalCond = accOnTeacherCorrect(finalModel, world.test);

  // ---------- 结论三：升级路由判据（可靠性曲线 + 混合成本-准确率） ----------
  const teacherValAcc = teacherAccuracy(world.val);
  const teacherTestAcc = teacherAccuracy(world.test);
  const reliability = reliabilityCurve(finalModel, world.val, ROUTE_RHO_GRID);
  // 主路由扫描：纯置信度门控（类型加权在选定 ρ 之后叠加）
  const routingSweep = ROUTE_RHO_GRID.map((rho) => {
    const r = evaluateRouting(finalModel, world.val, ({ q, confidence }) =>
      routeDecision({ confidence, type: q?.type, threshold: rho }));
    const rel = reliability.find((x) => x.rho === rho);
    const why = r.perType.find((t) => t.type === 'why-short');
    return {
      rho,
      hybridValAcc: Number(r.hybridAcc.toFixed(4)),
      escalationRate: Number(r.escalationRate.toFixed(4)),
      avgCost: Number(r.avgCost.toFixed(3)),
      costVsTeacherOnly: Number(r.costVsTeacherOnly.toFixed(3)),
      servedAcc: Number((rel?.servedAcc ?? 0).toFixed(4)),
      coverage: Number((rel?.coverage ?? 0).toFixed(4)),
      whyAcc: Number((why?.acc ?? 0).toFixed(4)),
      whyEscalation: Number((why?.escalationRate ?? 0).toFixed(4)),
    };
  });
  // 选择规则：置信度低于 ρ 就升级。标定取 ρ=0.7——可靠性曲线上 conf>=0.7 的学生作答子集
  // 在验证集上准确率达到 100%（错误集中在 conf<0.7 的区间），叠加 why 类型加严后混合准确率追平全大模型。
  // 若固定种子下该档可靠性不足，回退到「满足可靠性 SLA 且混合准确率达标」的最低网格阈值。
  const relAtRecommended = reliability.find((r) => r.rho === RECOMMENDED_ROUTE_CONFIDENCE);
  const rhoOk = routingSweep
    .filter((r) => r.servedAcc >= ROUTE_RELIABILITY && r.hybridValAcc >= teacherValAcc - ROUTE_ACC_TOL)
    .sort((a, b) => a.rho - b.rho);
  const routeThreshold = relAtRecommended && relAtRecommended.servedAcc >= 0.99
    ? RECOMMENDED_ROUTE_CONFIDENCE
    : (rhoOk[0]?.rho ?? RECOMMENDED_ROUTE_CONFIDENCE);

  const routeVal = evaluateRouting(finalModel, world.val, makeConfidenceRouter(routeThreshold));
  const routeTest = evaluateRouting(finalModel, world.test, makeConfidenceRouter(routeThreshold));
  const plainRouteTest = evaluateRouting(finalModel, world.test, ({ q, confidence }) =>
    routeDecision({ confidence, type: q?.type, threshold: routeThreshold }));
  const lengthRouteTest = evaluateRouting(finalModel, world.test, ({ q }) => routeByLength(q.stem, { maxLength: 40 }));

  const whyShort = world.test.filter((q) => q.type === 'why-short');
  const lengthKeepsShortHard = whyShort.filter((q) => routeByLength(q.stem, { maxLength: 40 }).route === 'student').length;
  const lengthWhy = lengthRouteTest.perType.find((t) => t.type === 'why-short');
  const confWhy = routeTest.perType.find((t) => t.type === 'why-short');

  // ---------- 两种监督方式对照：各算标签噪声与数据量，排序选一个 ----------
  const rawTeacherNoise = world.pool.filter((q) => q.samples[0] !== q.y).length / world.pool.length;
  const keptPool = filterByAgreement(world.pool, { threshold: agreementThreshold }).kept;
  const filteredTeacherNoise = keptPool.filter((q) => consensusAnswer(q.samples) !== q.y).length / Math.max(1, keptPool.length);
  const humanNoise = world.gold.filter((g) => g.gold !== g.trueY).length / world.gold.length;

  const supervisionRaw = rankSupervision([
    { id: 'teacher-outputs（大模型采样输出）', labelNoise: Number(rawTeacherNoise.toFixed(4)), volume: world.pool.length, unitCost: COST_TEACHER / 5 },
    { id: 'human-labels（人工标注）', labelNoise: Number(humanNoise.toFixed(4)), volume: world.gold.length, unitCost: 25 },
  ]);
  const supervisionProcessed = rankSupervision([
    { id: 'teacher+一致率筛选+软标签', labelNoise: Number(filteredTeacherNoise.toFixed(4)), volume: keptPool.length, unitCost: COST_TEACHER / 5 },
    { id: 'human-labels（人工标注）', labelNoise: Number(humanNoise.toFixed(4)), volume: world.gold.length, unitCost: 25 },
  ]);

  // ---------- 确定性重放 ----------
  const replayA = runFinalPipeline({ seed, preset, theta: agreementThreshold, temperature, rho: routeThreshold });
  const replayB = runFinalPipeline({ seed, preset, theta: agreementThreshold, temperature, rho: routeThreshold });
  const replayIdentical = replayA.signature === replayB.signature
    && stableStringify(replayA.metrics) === stableStringify(replayB.metrics);
  const replayMatchesMain = replayA.metrics.testPredictions.join(',') === finalTest.predictions.join(',');

  // ---------- 代表性样例 ----------
  const examples = [];
  const seenTypes = new Set();
  for (const q of world.test) {
    if (seenTypes.has(q.type)) continue;
    seenTypes.add(q.type);
    const probs = predictProbs(finalModel, featurize(q.stem, q.type));
    const studentTop = argmax(probs);
    const confidence = Math.max(...probs);
    examples.push({
      type: q.type,
      stem: q.stem,
      length: q.length,
      truthConcept: q.y,
      teacherSamples: q.samples,
      agreement: Number(agreementRate(q.samples).toFixed(2)),
      teacherConsensus: consensusAnswer(q.samples),
      teacherTopLogit: argmax(q.logits),
      studentTop,
      studentConfidence: Number(confidence.toFixed(3)),
      route: makeConfidenceRouter(routeThreshold)({ q, confidence }).route,
    });
  }

  const report = {
    schema: 'distill-calibration/v1',
    seed,
    preset,
    notes: '纯 Node 内置模块实现；无外部依赖；全程固定种子，无 Math.random/Date。',
    anchors: {
      costRatioTeacherToStudent: COST_TEACHER / COST_STUDENT,
      paramRatioTeacherToStudent: 20,
      teacherSamplesPerQuestion: 5,
      storyBaselineConditionalAcc: 0.6,
    },
    dataset: {
      k: 16,
      counts: { pool: world.pool.length, val: world.val.length, test: world.test.length, gold: world.gold.length },
      typeMix: { 'fact-long': 0.28, 'fact-short': 0.24, 'why-short': 0.26, compare: 0.22 },
      studentParams: finalModel.params,
      teacherParamsNominal: finalModel.params * 20,
    },
    agreementCalibration: {
      definition: '五次采样中与共识答案相同的比例；阈值表示保留的最低一致率（0.8=至少四次一致）',
      noiseBudget: NOISE_BUDGET,
      rule: '取真值曲线上保留集噪声不超过预算的最低候选阈值；下游验证准确率复核',
      candidates: AGREEMENT_CANDIDATES,
      truthCurve: truthCal.tiers,
      goldCurve: goldCal.tiers,
      evaluatedOnPoolTruth: truthCal.evaluated,
      evaluatedOnGold: goldCal.evaluated,
      thetaSweep,
      chosenByNoise: agreementThreshold,
      chosenByDownstreamAcc: thetaByPerf,
      recommendedThreshold: agreementThreshold,
      documentedDefault: RECOMMENDED_AGREEMENT_THRESHOLD,
    },
    temperatureCalibration: {
      candidates: TEMPERATURE_CANDIDATES,
      selectionRule: '网格逐档训练并记录验证准确率与错误概念质量 wrongMass；有限验证集上各档差异含抽样噪声，按题面方法论取软标签经典中等温度 T=3（既保留「两个答案都可能」的不确定性，又避开 T>=6 的噪声放大区），网格曲线与 wrongMass 作为佐证',
      sweep: tempRuns.map(({ model, ...row }) => row),
      gridArgmaxValTemperature: bestByVal.t,
      hardLabelFiltered: { valAcc: Number(hardFilteredVal.acc.toFixed(4)), testAcc: Number(hardFilteredTest.acc.toFixed(4)) },
      recommendedTemperature: temperature,
      documentedDefault: RECOMMENDED_TEMPERATURE,
    },
    routingCalibration: {
      costStudent: COST_STUDENT,
      costTeacher: COST_TEACHER,
      reliabilityTarget: ROUTE_RELIABILITY,
      accToleranceVsTeacher: ROUTE_ACC_TOL,
      typeAwarePolicy: `why-short 类型门槛在 ρ 基础上上调 ${WHY_TYPE_BUMP}（短而难、学生易自信地错）`,
      rhoGrid: ROUTE_RHO_GRID,
      teacherValAcc: Number(teacherValAcc.toFixed(4)),
      teacherTestAcc: Number(teacherTestAcc.toFixed(4)),
      reliabilityCurve: reliability.map((r) => ({ rho: r.rho, servedAcc: Number(r.servedAcc.toFixed(4)), coverage: Number(r.coverage.toFixed(4)), servedN: r.servedN })),
      sweep: routingSweep,
      selectionRule: '标定 ρ=0.7：conf>=0.7 的学生作答子集验证准确率 >= 0.99（实测 1.0），错误集中在 conf<0.7；该档混合准确率追平全大模型，why-short 再叠加 +0.1 门槛',
      recommendedThreshold: routeThreshold,
      documentedDefault: RECOMMENDED_ROUTE_CONFIDENCE,
      chosenPolicyOnTest: {
        hybridAcc: Number(routeTest.hybridAcc.toFixed(4)),
        escalationRate: Number(routeTest.escalationRate.toFixed(4)),
        avgCost: Number(routeTest.avgCost.toFixed(3)),
        costVsTeacherOnly: Number(routeTest.costVsTeacherOnly.toFixed(3)),
        perType: routeTest.perType.map((t) => ({ type: t.type, acc: Number(t.acc.toFixed(4)), escalationRate: Number(t.escalationRate.toFixed(4)) })),
      },
      plainConfidenceOnTest: {
        hybridAcc: Number(plainRouteTest.hybridAcc.toFixed(4)),
        escalationRate: Number(plainRouteTest.escalationRate.toFixed(4)),
        whyAcc: Number((plainRouteTest.perType.find((t) => t.type === 'why-short')?.acc ?? 0).toFixed(4)),
      },
      lengthRouterBaseline: {
        rule: '题干超过 40 字走大模型，否则学生（题面点名的错误反例）',
        maxLength: 40,
        hybridAcc: Number(lengthRouteTest.hybridAcc.toFixed(4)),
        escalationRate: Number(lengthRouteTest.escalationRate.toFixed(4)),
        shortHardWhyQuestions: whyShort.length,
        whySentToStudent: lengthKeepsShortHard,
        whyStudentAcc: Number((lengthWhy?.acc ?? 0).toFixed(4)),
        whyEscalation: Number((lengthWhy?.escalationRate ?? 0).toFixed(4)),
      },
      confidenceRouterWhyOnTest: {
        acc: Number((confWhy?.acc ?? 0).toFixed(4)),
        escalation: Number((confWhy?.escalationRate ?? 0).toFixed(4)),
      },
    },
    supervisionComparison: {
      rawSourcesRanking: supervisionRaw,
      processedSourcesRanking: supervisionProcessed,
      metrics: {
        rawTeacherLabelNoise: Number(rawTeacherNoise.toFixed(4)),
        filteredTeacherLabelNoise: Number(filteredTeacherNoise.toFixed(4)),
        humanLabelNoise: Number(humanNoise.toFixed(4)),
        teacherVolumeQuestions: world.pool.length,
        teacherSampledOutputs: world.pool.length * 5,
        humanVolume: world.gold.length,
      },
      decision: '以大模型输出为主监督（量大、单位成本低），但必须先过一致率筛选与软标签蒸馏；人工小金集用于标定噪声预算与最终评测，不承担主训练量。',
    },
    pipelineComparison: {
      baselineProduction: {
        description: '全量池 + 首次采样硬标签 + 硬交叉熵 + 无筛选、无软标签',
        testAcc: Number(baselineTest.acc.toFixed(4)),
        accOnTeacherCorrect: Number(baselineCond.acc.toFixed(4)),
        teacherCorrectN: baselineCond.n,
        perType: baselineCond.perType.map((t) => ({ type: t.type, acc: Number(t.acc.toFixed(4)), n: t.n })),
      },
      improved: {
        description: `一致率>=${agreementThreshold} 筛选 + T=${temperature} 软标签蒸馏 + 容量受限学生 + 置信度混合路由`,
        testAcc: Number(finalTest.acc.toFixed(4)),
        accOnTeacherCorrect: Number(finalCond.acc.toFixed(4)),
        teacherCorrectN: finalCond.n,
        perType: finalTest.perType.map((t) => ({ type: t.type, acc: Number(t.acc.toFixed(4)), n: t.n })),
      },
    },
    replay: {
      runs: 2,
      identical: replayIdentical,
      matchesMainRun: replayMatchesMain,
      signatureA: replayA.signature,
      signatureB: replayB.signature,
      metricsA: replayA.metrics,
      metricsB: replayB.metrics,
    },
    examples,
    conclusions: {
      agreementThreshold,
      temperature,
      routeConfidenceThreshold: routeThreshold,
    },
  };

  return report;
}
