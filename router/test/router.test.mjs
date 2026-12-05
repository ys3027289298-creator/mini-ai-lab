
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  pickModel, scoreComplexity, withFallback, summarize,
  hasReasoningSignal, confidenceRoute, routeRequest,
  escalationRate, calibrateThreshold, thresholdByCost, thresholdByDomain,
  escalationCost, savingsVsAllBig, expectedCost, tuneThreshold,
  retryGuard, compareStrategies, replayConsistent,
} from '../src/router.mjs';

const models = [
  { name: 'small', cost: 1, maxComplexity: 2 },
  { name: 'big', cost: 10, maxComplexity: 10 },
];
test('简单问题选便宜的', () => {
  assert.equal(pickModel('你好', models).name, 'small');
});
test('复杂问题选强的', () => {
  const q = '```code```\n1. 第一步\n2. 第二步\n3. 第三步\n请分析';
  assert.equal(pickModel(q, models).name, 'big');
});
test('预算限制排除贵的', () => {
  assert.equal(pickModel('你好', models, { budgetPerCall: 5 }).name, 'small');
});
test('无可用模型返回 null', () => {
  assert.equal(pickModel('你好', [], {}), null);
});

test('短问题复杂度低', () => {
  assert.equal(scoreComplexity('hi'), 0);
});
test('长问题复杂度高', () => {
  assert.ok(scoreComplexity('x'.repeat(300)) >= 2);
});
test('代码块加分', () => {
  assert.ok(scoreComplexity('```a```') >= 2);
});
test('多步指令加分', () => {
  assert.ok(scoreComplexity('1. a 2. b 3. c') >= 2);
});

test('第一个成功就用', async () => {
  const r = await withFallback(['a', 'b'], async (m) => m)(null);
  assert.equal(r.model, 'a');
});
test('失败后切备用', async () => {
  const r = await withFallback(['a', 'b'], async (m) => { if (m === 'a') throw new Error('x'); return m; })(null);
  assert.equal(r.model, 'b');
});
test('全部失败返回错误', async () => {
  const r = await withFallback(['a'], async () => { throw new Error('x'); })(null);
  assert.equal(r.ok, false);
});

test('统计各模型次数', () => {
  const s = summarize([{ model: 'a', cost: 2 }, { model: 'a', cost: 4 }]);
  assert.equal(s[0].n, 2);
  assert.equal(s[0].avgCost, 3);
});
test('按次数降序', () => {
  const s = summarize([{ model: 'b' }, { model: 'a' }, { model: 'a' }]);
  assert.equal(s[0].model, 'a');
});

// 语义信号：短而难的问题
test('为什么类短问题带推理信号', () => {
  assert.equal(hasReasoningSignal('为什么天是蓝的'), true);
});
test('闲聊不带推理信号', () => {
  assert.equal(hasReasoningSignal('今天天气不错'), false);
});
test('短推理问题不被长度分流坑：直接升级', () => {
  const r = routeRequest('为什么会这样', 0.9, { threshold: 0.5 });
  assert.equal(r.model, 'big');
  assert.equal(r.reason, 'reasoning_signal');
});

// 置信度路由
test('置信度达标走小模型', () => {
  const r = confidenceRoute(0.8, { threshold: 0.5 });
  assert.equal(r.model, 'small');
  assert.equal(r.escalate, false);
});
test('置信度不足升级大模型', () => {
  const r = confidenceRoute(0.3, { threshold: 0.5 });
  assert.equal(r.model, 'big');
  assert.equal(r.escalate, true);
});
test('原始置信度普遍偏低时先校准再判', () => {
  // 原始 0.4 低于 0.5，但校准后 0.4*1.5=0.6 不再升级
  const raw = confidenceRoute(0.4, { threshold: 0.5, calibrated: false });
  const fixed = confidenceRoute(0.4, { threshold: 0.5, calibration: { slope: 1.5, bias: 0 } });
  assert.equal(raw.escalate, true);
  assert.equal(fixed.escalate, false);
});
test('非法置信度按升级处理（保守）', () => {
  assert.equal(confidenceRoute(NaN, { threshold: 0.5 }).escalate, true);
});
test('普通查询按置信度走', () => {
  assert.equal(routeRequest('讲个笑话', 0.2, { threshold: 0.5 }).model, 'big');
  assert.equal(routeRequest('讲个笑话', 0.9, { threshold: 0.5 }).model, 'small');
});

// 升级率
test('升级率等于低于阈值的占比', () => {
  const samples = [0.9, 0.8, 0.3, 0.2, 0.6];
  assert.equal(escalationRate(samples, 0.5), 0.4);
});
test('空样本升级率为 0', () => {
  assert.equal(escalationRate([], 0.5), 0);
});

// 阈值校准：目标升级率反推
test('按目标升级率 20% 校准阈值，实际升级率误差不超过两成', () => {
  const samples = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95];
  const target = 0.2;
  const t = calibrateThreshold(samples, target);
  const actual = escalationRate(samples, t);
  // 两成相对误差：目标 0.2 允许 [0.16, 0.24]
  assert.ok(Math.abs(actual - target) / target <= 0.2, `actual=${actual}`);
  assert.equal(actual, 0.2);
});
test('目标升级率 50% 校准取中位数', () => {
  const samples = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95];
  const t = calibrateThreshold(samples, 0.5);
  assert.ok(Math.abs(escalationRate(samples, t) - 0.5) / 0.5 <= 0.2);
});
test('置信度有重复值时校准误差仍在两成内', () => {
  const samples = [0.2, 0.2, 0.2, 0.5, 0.5, 0.8, 0.8, 0.9, 0.9, 0.95];
  const target = 0.3;
  const actual = escalationRate(samples, calibrateThreshold(samples, target));
  assert.ok(Math.abs(actual - target) / target <= 0.2, `actual=${actual}`);
});
test('目标 0 与 1 的边界', () => {
  const samples = [0.2, 0.8];
  assert.equal(escalationRate(samples, calibrateThreshold(samples, 0)), 0);
  assert.equal(escalationRate(samples, calibrateThreshold(samples, 1)), 1);
});
test('校准只依赖输入样本，重放结果一致', () => {
  const samples = [0.3, 0.1, 0.8, 0.5, 0.2, 0.9];
  assert.equal(calibrateThreshold(samples, 0.4), calibrateThreshold([...samples], 0.4));
});

// 代价定阈值
test('答错代价越高阈值越松（越容易升级）', () => {
  const cheap = thresholdByCost(10, 10);
  const expensive = thresholdByCost(100, 10);
  assert.ok(expensive < cheap);
  assert.equal(cheap, 0.5);
});
test('阈值由误升级代价占两类代价之和定出', () => {
  assert.equal(thresholdByCost(30, 10), 0.25);
});
test('事实场景保守、闲聊激进', () => {
  const factual = thresholdByDomain('factual');
  const casual = thresholdByDomain('casual');
  assert.ok(factual < casual);
});

// 成本口径
test('升级花费 = 升级率 × 单价差', () => {
  const samples = [0.9, 0.8, 0.3, 0.2, 0.6]; // 升级率 0.4，价差 9
  assert.equal(escalationCost(samples, 0.5, { smallCost: 1, bigCost: 10 }), 3.6);
});
test('相对全走大模型的节省 = 未升级占比 × 单价差', () => {
  const samples = [0.9, 0.8, 0.3, 0.2, 0.6];
  assert.ok(Math.abs(savingsVsAllBig(samples, 0.5, { smallCost: 1, bigCost: 10 }) - 5.4) < 1e-9);
});
test('期望成本计入答错代价，平衡点可选', () => {
  const samples = [0.9, 0.8, 0.3, 0.2, 0.6];
  const costs = { smallCost: 1, bigCost: 10, missCost: 50, smallErrorRate: 0.3 };
  const r = expectedCost(samples, 0.5, costs); // 1 + 0.4*9 + 0.6*0.3*50
  assert.ok(Math.abs(r - 13.6) < 1e-9);
});
test('调参在候选阈值中选期望成本最低的', () => {
  const samples = [0.9, 0.8, 0.3, 0.2, 0.6];
  const costs = { smallCost: 1, bigCost: 10, missCost: 50, smallErrorRate: 0.3 };
  const best = tuneThreshold(samples, [0.25, 0.5, 0.85], costs);
  assert.ok(best.threshold === 0.85 || best.threshold === 0.5);
  // 高阈值（0.85）升级率 0.8，答错概率低，期望成本应不高于其他选项
  for (const t of [0.25, 0.5]) {
    assert.ok(best.expected <= expectedCost(samples, t, costs));
  }
});

// 重试反例
test('小模型反复重试超过大模型价时报警', () => {
  const r = retryGuard({ smallCost: 1, bigCost: 10, retries: 12 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'retries_beat_big_model');
});
test('重试成本可控时放行', () => {
  assert.equal(retryGuard({ smallCost: 1, bigCost: 10, retries: 5 }).ok, true);
});

// 两种判断方式对照
test('按单位准确率成本排序选策略', () => {
  const feature = { name: 'feature', judgeCost: 0.1, accuracy: 0.6 }; // 0.167
  const confidence = { name: 'confidence', judgeCost: 1, accuracy: 0.9 }; // 1.11
  const { best, ranking } = compareStrategies([confidence, feature]);
  assert.equal(best.name, 'feature');
  assert.equal(ranking[0].name, 'feature');
});
test('单位成本相同取准确率高的', () => {
  const a = { name: 'a', judgeCost: 0.5, accuracy: 0.5 };
  const b = { name: 'b', judgeCost: 1, accuracy: 1 };
  assert.equal(compareStrategies([a, b]).best.name, 'b');
});

// 确定性重放
test('同一批请求重放两次路由结果一致', () => {
  const requests = [
    { query: '为什么会失败', confidence: 0.9 },
    { query: '你好', confidence: 0.2 },
    { query: '讲个笑话', confidence: 0.9 },
  ];
  const route = (r) => routeRequest(r.query, r.confidence, { threshold: 0.5 });
  const check = replayConsistent(requests, route);
  assert.equal(check.consistent, true);
  assert.equal(check.n, 3);
});
test('路由函数不稳定时能定位到分歧位置', () => {
  // 前两次（第一轮）与后两次（重放轮）结果不同，模拟依赖时间/随机量的非确定路由
  const answers = ['small', 'big', 'big', 'big'];
  let i = 0;
  const route = () => ({ model: answers[i++] });
  const check = replayConsistent([{}, {}], route);
  assert.equal(check.consistent, false);
  assert.equal(check.index, 0);
});
