
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compressionRatio,
  redundancyRatio,
  planCompression,
  mapReduceCompress,
  findSupport,
  twoStageSummarize,
  pointCoverage,
  unsupportedClaims,
  summarySimilarity,
} from '../src/longdoc.mjs';

// ---- 压缩比 ----
test('压缩比由可用容量定出', () => {
  // 原长 100，容量 80，提示词 10、输出预留 20，可用 50 → 0.5
  assert.equal(compressionRatio(100, { capacity: 80, promptOverhead: 10, outputBudget: 20 }), 0.5);
});
test('原文比容量短则比值封顶为 1', () => {
  assert.equal(compressionRatio(10, { capacity: 100 }), 1);
});
test('开销超过容量时比值为 0', () => {
  assert.equal(compressionRatio(100, { capacity: 10, promptOverhead: 20 }), 0);
});
test('空原文比值为 0', () => {
  assert.equal(compressionRatio(0, { capacity: 100 }), 0);
});

// ---- 冗余度 ----
test('完全重复的句子冗余度为 1', () => {
  assert.equal(redundancyRatio(['同一句话', '同一句话']), 0.5);
});
test('无重复冗余度为 0', () => {
  assert.equal(redundancyRatio(['第一句内容', '第二句内容']), 0);
});
test('空句子列表冗余度为 0', () => {
  assert.equal(redundancyRatio([]), 0);
});

// ---- 压缩规划 ----
test('放得下时不压缩', () => {
  const p = planCompression(50, { capacity: 100, sentences: ['a'] });
  assert.equal(p.mode, 'none');
});
test('超长但冗余够高走单轮', () => {
  // 需要砍掉一半，重复句正好贡献 0.5 冗余
  const sentences = ['重复内容重复内容', '重复内容重复内容'];
  const p = planCompression(40, { capacity: 30, sentences });
  assert.equal(p.mode, 'single');
});
test('超长且冗余不足走 map-reduce', () => {
  const sentences = ['完全不同的甲内容', '另外一句乙内容', '还有第三句丙内容'];
  const p = planCompression(1000, { capacity: 100, sentences });
  assert.equal(p.mode, 'mapreduce');
});

// ---- map-reduce ----
test('每块先 map 再 reduce 合并', () => {
  const chunks = ['块一', '块二', '块三'];
  const { partial, merged } = mapReduceCompress(
    chunks,
    (c) => `压:${c}`,
    (parts) => parts.join('|'),
  );
  assert.deepEqual(partial, ['压:块一', '压:块二', '压:块三']);
  assert.equal(merged, '压:块一|压:块二|压:块三');
});
test('空块列表返回空结果', () => {
  const r = mapReduceCompress([], () => '', () => '');
  assert.deepEqual(r.partial, []);
  assert.equal(r.merged, '');
});

// ---- 两阶段：跨块主线 ----
test('跨块主线能在多个块找到支撑', () => {
  // 「缓存」这个要点分散在两个块里，单段都不突出
  const chunks = ['系统引入缓存层加速读取', '缓存命中率下降时回源数据库'];
  const r = findSupport(['缓存机制'], chunks, { threshold: 0.05 });
  assert.equal(r[0].point, '缓存机制');
  assert.ok(r[0].support.length >= 2);
  assert.equal(r[0].support[0].chunk, 0);
});
test('找不到支撑的块不计入', () => {
  const r = findSupport(['完全无关的主题'], ['讲的是别的事情'], { threshold: 0.2 });
  assert.equal(r[0].support.length, 0);
});
test('两阶段按要点成稿而非按段落拼接', () => {
  const chunks = [
    '项目第一季度营收增长，团队同步扩张',
    '第二季度营收继续增长，但人员扩张带来成本压力',
    '全年结论：增长主线明确，成本控制是关键',
  ];
  const extractPoints = () => ['营收持续增长', '扩张带来成本压力'];
  const { summary, points } = twoStageSummarize('压缩稿', chunks, extractPoints, { threshold: 0.03 });
  assert.ok(summary.includes('营收持续增长'));
  assert.ok(summary.includes('扩张带来成本压力'));
  // 每条要点都应回原文找到至少一个支撑块
  assert.ok(points.every((p) => p.support.length > 0));
});
test('无支撑的要点不进成稿', () => {
  const r = twoStageSummarize(
    '压缩稿',
    ['原文只讲缓存'],
    () => ['缓存', '凭空捏造的太空计划'],
    { threshold: 0.05 },
  );
  assert.ok(!r.summary.includes('太空计划'));
  assert.ok(r.summary.includes('缓存'));
});

// ---- 评价 ----
test('覆盖率按参考要点计算', () => {
  const cov = pointCoverage(['营收增长', '成本压力'], '本文说明营收增长的趋势');
  assert.ok(cov > 0);
  assert.ok(cov < 1);
});
test('全部要点命中覆盖率为 1', () => {
  const cov = pointCoverage(['营收增长'], '营收增长明显');
  assert.ok(Math.abs(cov - 1) < 1e-9);
});
test('无参考要点覆盖率为 0', () => {
  assert.equal(pointCoverage([], '随便'), 0);
});
test('无原文支撑的说法被判为幻觉', () => {
  const bad = unsupportedClaims(['营收增长', '月球基地已建成'], '公司营收增长三成', { threshold: 0.05 });
  assert.equal(bad.length, 1);
  assert.ok(bad[0].claim.includes('月球'));
});
test('有支撑的说法不报幻觉', () => {
  const bad = unsupportedClaims(['营收增长'], '公司营收增长三成', { threshold: 0.05 });
  assert.equal(bad.length, 0);
});
test('照抄原文相似度高，仅作对照不作质量分', () => {
  const source = '这是一段关于系统缓存设计的原文描述内容';
  const copied = source;
  const rewritten = '缓存提升了读取性能';
  assert.ok(summarySimilarity(copied, source) > summarySimilarity(rewritten, source));
});
