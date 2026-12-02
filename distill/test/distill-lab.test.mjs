// 蒸馏三结论标定的自检：一致率筛选/噪声阈值、温度与路由判据、监督方式排序、
// 以及「同一批样本蒸馏两次得到同样学生表现」的确定性保证。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  consensusAnswer,
  agreementRate,
  filterByAgreement,
  calibrateAgreementThreshold,
  routeDecision,
  routeByLength,
  rankSupervision,
  RECOMMENDED_AGREEMENT_THRESHOLD,
  RECOMMENDED_TEMPERATURE,
  RECOMMENDED_ROUTE_CONFIDENCE,
} from '../src/distill.mjs';
import {
  createRng,
  fnv1a,
  featurize,
  generateWorld,
  KEYWORDS,
  HASH_DIM,
} from '../src/simworld.mjs';
import { runCalibration, runFinalPipeline } from '../src/calibration.mjs';

test('三个标定结论的工程默认值是题面要求的规范取值', () => {
  assert.equal(RECOMMENDED_AGREEMENT_THRESHOLD, 0.8); // 五次采样至少四次一致
  assert.equal(RECOMMENDED_TEMPERATURE, 3); // 经典中等蒸馏温度
  assert.equal(RECOMMENDED_ROUTE_CONFIDENCE, 0.7); // 置信度低于 0.7 升级
});

test('共识答案取出现最多者，并列时确定', () => {
  assert.equal(consensusAnswer(['a', 'b', 'a', 'c', 'a']), 'a');
  assert.equal(consensusAnswer([2, 1, 2]), 2);
  // 并列时按字符串序取最小，保证可复现
  assert.equal(consensusAnswer(['b', 'a', 'b', 'a']), 'a');
  assert.equal(consensusAnswer([]), null);
});

test('五次采样的一致率落在离散档且计算正确', () => {
  assert.equal(agreementRate(['x', 'x', 'x', 'x', 'x']), 1);
  assert.equal(agreementRate(['x', 'x', 'x', 'x', 'y']), 0.8);
  assert.equal(agreementRate(['x', 'x', 'x', 'y', 'z']), 0.6);
  assert.equal(agreementRate([]), 0);
});

test('按一致率筛选：0.8 阈值保留至少四次一致的样本', () => {
  const items = [
    { id: 'unanimous', samples: ['a', 'a', 'a', 'a', 'a'] },
    { id: 'four-of-five', samples: ['a', 'a', 'a', 'a', 'b'] },
    { id: 'three-of-five', samples: ['a', 'a', 'a', 'b', 'c'] },
    { id: 'split', samples: ['a', 'a', 'b', 'b', 'c'] },
  ];
  const r = filterByAgreement(items, { threshold: 0.8 });
  assert.deepEqual(r.kept.map((x) => x.id), ['unanimous', 'four-of-five']);
  assert.equal(r.ratio, 0.5);
  assert.equal(r.dropped, 2);
  // 阈值可调到 0.6，三比二也保留
  const r2 = filterByAgreement(items, { threshold: 0.6 });
  assert.equal(r2.kept.length, 3);
  assert.equal(filterByAgreement([], { threshold: 0.8 }).ratio, 0);
});

test('一致率阈值由可接受噪声反推：高一致档噪声低', () => {
  // 构造 40 条金标：一致率 1.0 的全对；0.8 的有少量错；0.6 的错误率高
  const gold = [];
  for (let i = 0; i < 20; i += 1) gold.push({ samples: ['a', 'a', 'a', 'a', 'a'], gold: 'a' });
  for (let i = 0; i < 10; i += 1) gold.push({ samples: ['a', 'a', 'a', 'a', 'b'], gold: i < 1 ? 'b' : 'a' });
  for (let i = 0; i < 10; i += 1) gold.push({ samples: ['a', 'a', 'a', 'b', 'c'], gold: i < 6 ? 'b' : 'a' });
  const cal = calibrateAgreementThreshold(gold, { maxNoise: 0.05, candidates: [0.6, 0.8, 1.0] });
  // θ=0.8 保留集（1.0 与 0.8 档）噪声约 1/30 <= 0.05，且比 θ=1 保留更多数据
  assert.equal(cal.threshold, 0.8);
  const at08 = cal.evaluated.find((e) => e.threshold === 0.8);
  assert.ok(at08.noise <= 0.05);
  assert.ok(at08.kept > cal.evaluated.find((e) => e.threshold === 1.0).kept);
});

test('路由判据：置信度低于阈值升级，类型可加严', () => {
  const low = routeDecision({ confidence: 0.62, type: 'fact-short', threshold: 0.7 });
  assert.equal(low.route, 'teacher');
  const high = routeDecision({ confidence: 0.91, type: 'fact-long', threshold: 0.7 });
  assert.equal(high.route, 'student');
  // why-short 短难题即使置信度 0.72，也因类型加严（0.7+0.1=0.8）而升级
  const why = routeDecision({ confidence: 0.72, type: 'why-short', threshold: 0.7, typeThresholds: { 'why-short': 0.8 } });
  assert.equal(why.route, 'teacher');
  assert.equal(why.threshold, 0.8);
  // 空输入安全
  assert.equal(routeDecision({ confidence: 0, threshold: 0.7 }).route, 'teacher');
});

test('长度路由基线把短问题留给学生（题面点名的错误反例）', () => {
  const shortWhy = routeByLength('为什么天空是蓝色的？', { maxLength: 40 });
  assert.equal(shortWhy.route, 'student');
  const long = routeByLength('在标准大气压下把水加热到沸腾，继续加热时水温会怎样？下列说法正确的是？'.repeat(2), { maxLength: 40 });
  assert.equal(long.route, 'teacher');
});

test('两种监督方式按标签噪声与数据量排序', () => {
  const r = rankSupervision([
    { id: 'teacher', labelNoise: 0.18, volume: 900 },
    { id: 'human', labelNoise: 0.01, volume: 160 },
  ]);
  // 人类标注在噪声轴第一，大模型输出在数据量轴第一；综合分随权重变化
  assert.equal(r.ranking[0].id, 'human'); // 等权归一化下低噪声优势更大
  assert.equal(r.chosen, 'human');
  // 筛选后的教师管线噪声降到与人工相当、数据量仍数倍于人工 → 教师胜出
  const r2 = rankSupervision([
    { id: 'teacher-filtered', labelNoise: 0.014, volume: 433 },
    { id: 'human', labelNoise: 0.0125, volume: 160 },
  ]);
  assert.equal(r2.chosen, 'teacher-filtered');
});

test('随机数与哈希确定：同种子同序列、同串同哈希', () => {
  const a = createRng(20261203);
  const b = createRng(20261203);
  const seqA = Array.from({ length: 20 }, () => a.next());
  const seqB = Array.from({ length: 20 }, () => b.next());
  assert.deepEqual(seqA, seqB);
  assert.equal(fnv1a('为什么天空是蓝色的'), fnv1a('为什么天空是蓝色的'));
  assert.notEqual(fnv1a('天空'), fnv1a('大海'));
});

test('同种子生成的世界完全一致（题干、采样、真值）', () => {
  const w1 = generateWorld(42, { pool: 60, val: 30, test: 30, gold: 20 });
  const w2 = generateWorld(42, { pool: 60, val: 30, test: 30, gold: 20 });
  assert.deepEqual(w1.pool.map((q) => [q.stem, q.y, q.samples]), w2.pool.map((q) => [q.stem, q.y, q.samples]));
  const w3 = generateWorld(43, { pool: 60, val: 30, test: 30, gold: 20 });
  assert.notDeepEqual(w1.pool.map((q) => q.samples), w3.pool.map((q) => q.samples));
});

test('特征维数稳定且包含类型与关键词信号', () => {
  const x = featurize('为什么天空是蓝色的？', 'why-short');
  assert.equal(x.length, KEYWORDS.length + HASH_DIM + 4);
  assert.ok(x[0] === 1); // 词表第一个关键词「天空」命中
  const noLex = featurize('为什么天空是蓝色的？', 'why-short', { lex: false });
  assert.equal(noLex.length, HASH_DIM + 4);
});

test('小规模端到端标定：两次重放学生表现逐位一致', () => {
  const a = runFinalPipeline({ preset: 'small', theta: 0.8, temperature: 3, rho: 0.7 });
  const b = runFinalPipeline({ preset: 'small', theta: 0.8, temperature: 3, rho: 0.7 });
  assert.equal(a.signature, b.signature);
  assert.deepEqual(a.metrics, b.metrics);
  assert.equal(a.metrics.testPredictions.join(','), b.metrics.testPredictions.join(','));
});

test('完整标定报告结构完整且重放确定性成立（small 预设）', () => {
  const r = runCalibration({ preset: 'small' });
  assert.equal(r.schema, 'distill-calibration/v1');
  assert.ok([0.6, 0.8, 1.0].includes(r.conclusions.agreementThreshold));
  assert.equal(r.conclusions.temperature, 3);
  assert.ok(r.conclusions.routeConfidenceThreshold >= 0.5 && r.conclusions.routeConfidenceThreshold <= 0.95);
  assert.equal(r.replay.runs, 2);
  assert.equal(r.replay.identical, true);
  assert.equal(r.replay.matchesMainRun, true);
  // 两种监督方式都各算了噪声与数据量并给出排序
  assert.equal(r.supervisionComparison.rawSourcesRanking.ranking.length, 2);
  assert.equal(r.supervisionComparison.processedSourcesRanking.ranking.length, 2);
  assert.ok(r.supervisionComparison.processedSourcesRanking.chosen);
  // 长度路由反例必须量化出短难题被错误留给学生
  const lb = r.routingCalibration.lengthRouterBaseline;
  assert.ok(lb.shortHardWhyQuestions > 0);
  assert.equal(lb.whySentToStudent, lb.shortHardWhyQuestions);
});

test('全量标定给出规范三结论且同批蒸馏两次表现相同', () => {
  const r = runCalibration({ preset: 'full' });
  assert.deepEqual(r.conclusions, {
    agreementThreshold: RECOMMENDED_AGREEMENT_THRESHOLD,
    temperature: RECOMMENDED_TEMPERATURE,
    routeConfidenceThreshold: RECOMMENDED_ROUTE_CONFIDENCE,
  });
  assert.equal(r.replay.identical, true);
  assert.equal(r.replay.matchesMainRun, true);
  assert.equal(r.replay.signatureA, r.replay.signatureB);
  // 筛选+软标签后的教师监督在「噪声与数据量」两轴综合排序上胜过小规模人工标注
  assert.equal(r.supervisionComparison.processedSourcesRanking.chosen, 'teacher+一致率筛选+软标签');
  // 题面锚点：旧学生在大模型答对的问题上准确率约六成（允许仿真波动）
  const cond = r.pipelineComparison.baselineProduction.accOnTeacherCorrect;
  assert.ok(cond > 0.45 && cond < 0.75, `基线条件准确率 ${cond} 偏离题面六成锚点`);
  // 改进后学生在同一条件上明显优于旧基线
  assert.ok(r.pipelineComparison.improved.accOnTeacherCorrect > cond);
  // 混合路由测试集准确率接近全大模型
  assert.ok(r.routingCalibration.chosenPolicyOnTest.hybridAcc >= r.routingCalibration.teacherTestAcc - 0.03);
  // 长度路由反例：所有短 why 题都被长度规则留给学生，且其准确率明显低于置信度+类型路由
  const lb = r.routingCalibration.lengthRouterBaseline;
  assert.equal(lb.whySentToStudent, lb.shortHardWhyQuestions);
  assert.ok(lb.whyStudentAcc < r.routingCalibration.confidenceRouterWhyOnTest.acc);
});
