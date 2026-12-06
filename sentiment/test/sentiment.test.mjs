
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  score, applyIntensity, label, aggregate,
  splitPhrases, scoreScope, isIronic, analyze, priority,
  curve, lowestPoint, classifyDomain, recallByCategory, reviewRoute, chooseApproach,
} from '../src/sentiment.mjs';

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

// 反讽：字面正向、实际负向
const ironyPatterns = ['真是好', /可真"好"/];
test('反讽句式整体极性取反', () => {
  const r = analyze(['服务', '真', '好'], {
    lexicon: { 好: 2, 真: 0 }, text: '服务真是好', ironyPatterns,
  });
  assert.equal(r.ironic, true);
  assert.equal(r.score, -2);
});
test('非反讽句正常判正', () => {
  const r = analyze(['服务', '好'], { lexicon: { 好: 2 }, text: '服务好', ironyPatterns });
  assert.equal(r.ironic, false);
  assert.equal(r.score, 2);
});

// 否定作用域：覆盖整个短语，不只翻紧邻的下一个词
test('否定覆盖短语内全部情感词', () => {
  // good + great = 5，被 not 整体翻转
  assert.equal(scoreScope(['not', 'good', 'and', 'great'], lex), -5);
});
test('边界处否定不跨界', () => {
  // not good = -2；但 good 在句号后独立 = +2
  assert.equal(scoreScope(['not', 'good', '.', 'good'], lex), 0);
});

// 程度参与分流：紧急工单 vs 普通回访
test('非常不满意判紧急', () => {
  const r = analyze(['非常', '不满意'], {
    lexicon: { 不满意: -2 }, intensity: { 非常: 2.5 },
  });
  assert.equal(r.score, -5);
  assert.equal(priority(r.score), 'urgent');
});
test('有点不满意判普通回访', () => {
  const r = analyze(['有点', '不满意'], {
    lexicon: { 不满意: -2 }, intensity: { 有点: 0.5 },
  });
  assert.equal(r.score, -1);
  assert.equal(priority(r.score), 'normal');
});

// 情绪曲线：取最低点，不靠最后一句
test('整段情绪曲线取最低点并保留时间点', () => {
  const turns = [
    { t: '00:00', tokens: ['坏'] },
    { t: '05:00', tokens: ['非常', '坏'] },
    { t: '10:00', tokens: ['谢谢'] },
  ];
  const scorer = (tokens) => analyze(tokens, {
    lexicon: { 坏: -2, 谢谢: 1 }, intensity: { 非常: 2.5 },
  }).score;
  const points = curve(turns, scorer);
  const low = lowestPoint(points);
  assert.equal(low.t, '05:00');
  assert.equal(low.score, -5);
});

// 领域差异：品类词表优先，全局兜底且阈值更宽松
const lexicons = {
  美妆: { 冲: -2 },   // 美妆品类里"冲"指刺激皮肤，负向
  global: {},          // 全局没有该词
};
test('品类词表判负向', () => {
  const r = classifyDomain(['有点', '冲'], '美妆', lexicons);
  assert.equal(r.label, 'negative');
  assert.equal(r.source, '美妆');
});
test('兜底阈值宽松：拿不准判中性', () => {
  const r = classifyDomain(['冲'], '食品', lexicons);
  assert.equal(r.label, 'neutral');
  assert.equal(r.source, 'global');
});

// 整体准确率掩盖少数派：负向召回单独看
test('高准确率也可能漏掉负向', () => {
  const stats = recallByCategory([
    { category: 'C', actual: 'positive', predicted: 'positive' },
    { category: 'C', actual: 'positive', predicted: 'positive' },
    { category: 'C', actual: 'positive', predicted: 'positive' },
    { category: 'C', actual: 'negative', predicted: 'positive' },
  ]);
  assert.equal(stats.C.accuracy, 0.75);
  assert.equal(stats.C.negativeRecall, 0);
});

// 复核路由：正向也抽，弱品类全量
test('弱品类不论正负全量复核', () => {
  assert.equal(
    reviewRoute({ label: 'positive', category: 'C' }, { C: 0.5 }),
    'review',
  );
});
test('负向工单必进人工队列', () => {
  assert.equal(
    reviewRoute({ label: 'negative', category: 'C' }, { C: 0.99 }),
    'review',
  );
});
test('正向按错误率抽样：抽中复核', () => {
  const route = reviewRoute(
    { label: 'positive', category: 'C' }, { C: 0.8 }, { rng: () => 0.1 },
  );
  assert.equal(route, 'review'); // 1 - 0.8 = 0.2，0.1 落在内
});
test('正向抽样没抽中则关闭', () => {
  const route = reviewRoute(
    { label: 'positive', category: 'C' }, { C: 0.8 }, { rng: () => 0.9 },
  );
  assert.equal(route, 'close');
});

// 路线取舍：准确率与可维护性两个指标各算一次
test('权重偏向准确率时模型胜出', () => {
  const r = chooseApproach(
    [
      { name: 'rules', accuracy: 0.78, maintainability: 0.9 },
      { name: 'model', accuracy: 0.9, maintainability: 0.6 },
    ],
    { accuracy: 0.8, maintainability: 0.2 },
  );
  assert.equal(r.pick, 'model');
  assert.equal(r.ranked.length, 2);
});
test('权重偏向可维护性时规则胜出', () => {
  const r = chooseApproach(
    [
      { name: 'rules', accuracy: 0.78, maintainability: 0.9 },
      { name: 'model', accuracy: 0.9, maintainability: 0.6 },
    ],
    { accuracy: 0.3, maintainability: 0.7 },
  );
  assert.equal(r.pick, 'rules');
});
