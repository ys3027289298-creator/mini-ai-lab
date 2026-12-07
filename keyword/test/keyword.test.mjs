
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokens, rank, phrases, dropSubsumed, corpusStats, thresholdFor, deriveStopwords, audit } from '../src/keyword.mjs';

test('切词转小写', () => {
  assert.deepEqual(tokens('Hello World'), ['hello', 'world']);
});
test('标点被清掉', () => {
  assert.deepEqual(tokens('a, b.'), ['a', 'b']);
});
test('按频次排序', () => {
  const r = rank('alpha alpha beta');
  assert.equal(r[0].word, 'alpha');
});
test('停用词被过滤', () => {
  const r = rank('the alpha the', { stopwords: ['the'] });
  assert.equal(r.length, 1);
});
test('单词被过滤', () => {
  assert.equal(rank('a ab').length, 1);
});
test('限制返回条数', () => {
  assert.ok(rank('aa bb cc dd', { top: 2 }).length <= 2);
});
test('相邻高频词合成短语', () => {
  const r = phrases('new york new york');
  assert.equal(r[0].phrase, 'new york');
});
test('只出现一次的短语不算', () => {
  assert.equal(phrases('a b c d').length, 0);
});
test('短碎片被剔除', () => {
  const r = dropSubsumed([{ word: 'new' }, { word: 'new york' }]);
  assert.equal(r.length, 1);
});
test('不相关的都保留', () => {
  assert.equal(dropSubsumed([{ word: 'a' }, { word: 'b' }]).length, 2);
});

// 客诉语料：口语填充词在同一篇里反复出现，真正的关键词每篇只出现一次
const COMPLAINTS = [
  '那个 就是 已经 请问 谢谢 我 上个月 买 的 课程 说好 七天 退款 那个 就是 已经 请问 谢谢 钱 还 没 到账 那个 就是 已经 请问 谢谢 你们 帮 我 催 一下 客服 那个 就是 已经 请问 谢谢',
  '那个 就是 已经 请问 谢谢 客服 说 三天 到账 结果 拖 了 九天 那个 就是 已经 请问 谢谢 我 催 了 两 次 那个 就是 已经 请问 谢谢 还是 没 到账 那个 就是 已经 请问 谢谢',
  '那个 就是 已经 请问 谢谢 退款 状态 写 完成 但 银行卡 没 到账 那个 就是 已经 请问 谢谢 请问 卡 在 哪 一步 那个 就是 已经 请问 谢谢 客服 一直 没 回 那个 就是 已经 请问 谢谢',
  '那个 就是 已经 请问 谢谢 我 三天 前 申请 退款 那个 就是 已经 请问 谢谢 七天 过去 了 还 没 到账 那个 就是 已经 请问 谢谢 麻烦 查 一下 那个 就是 已经 请问 谢谢',
  '那个 就是 已经 请问 谢谢 订单 号 我 贴 在 下面 那个 就是 已经 请问 谢谢 请 帮 我 跟进 退款 进度 那个 就是 已经 请问 谢谢 已经 这么 久 了 那个 就是 已经 请问 谢谢',
];

// 技术问答语料：接口、超时、重试在这类语料里到处都有，是唯一有用的词
const TECH_QA = [
  '接口 超时 重试 请问 接口 超时 要 重试 几 次 接口 超时 后 重试 还是 失败 接口 调用 超时 怎么 重试',
  '接口 超时 重试 为什么 接口 超时 我 设置 了 重试 三次 还是 超时 接口 超时 重试 的 间隔 是 多少',
  '接口 超时 重试 网关 接口 超时 上游 重试 会 不会 重复 下单 接口 超时 要不要 重试',
  '接口 超时 重试 数据库 接口 超时 和 重试 的 关系 接口 超时 之后 重试 读 到 旧 数据',
  '接口 超时 重试 客户端 接口 超时 客户端 自动 重试 怎么 关 接口 超时 重试 对 幂等 的 要求',
];

test('统计词频和文档频率', () => {
  const s = corpusStats(['a ab ab', 'ab cd']);
  const ab = s.find((x) => x.word === 'ab');
  assert.equal(ab.tf, 3);
  assert.equal(ab.df, 2);
  assert.equal(ab.ratio, 1.5);
});
test('同一篇反复出现的词比值高', () => {
  const s = corpusStats(['aa aa aa bb', 'aa bb']);
  const aa = s.find((x) => x.word === 'aa');
  assert.equal(aa.ratio, 2);
});

test('语料小阈值高', () => {
  assert.equal(thresholdFor(5), 3);
});
test('语料中等阈值降', () => {
  assert.equal(thresholdFor(50), 2.5);
});
test('语料大阈值再降', () => {
  assert.equal(thresholdFor(500), 2);
});
test('空语料没有阈值', () => {
  assert.equal(thresholdFor(0), Infinity);
});

test('客诉语料自动剔掉口语词', () => {
  const r = deriveStopwords(COMPLAINTS, { domain: 'support', thresholds: { support: 2.5 } });
  for (const w of ['那个', '就是', '已经', '请问', '谢谢']) assert.ok(r.stopwords.includes(w), w);
});
test('客诉语料不剔真正的关键词', () => {
  const r = deriveStopwords(COMPLAINTS, { domain: 'support', thresholds: { support: 2.5 } });
  for (const w of ['退款', '七天', '到账', '催', '客服']) assert.ok(!r.stopwords.includes(w), w);
});
test('自动停用词之后关键词能看了', () => {
  const r = deriveStopwords(COMPLAINTS, { domain: 'support', thresholds: { support: 2.5 } });
  const words = rank(COMPLAINTS[0], { stopwords: r.stopwords, top: 20 }).map((x) => x.word);
  for (const w of ['退款', '七天', '到账', '催', '客服']) assert.ok(words.includes(w), w);
});

test('全局阈值误伤技术问答', () => {
  // 阈值按全局共用时，接口、超时、重试会被当成停用词
  const r = deriveStopwords(TECH_QA, { domain: 'tech', thresholds: { tech: 2.5 } });
  for (const w of ['接口', '超时', '重试']) assert.ok(r.stopwords.includes(w), w);
});
test('按领域阈值保住技术词', () => {
  const r = deriveStopwords(TECH_QA, { domain: 'tech', thresholds: { tech: 3.5 } });
  for (const w of ['接口', '超时', '重试']) assert.ok(!r.stopwords.includes(w), w);
});
test('技术问答的关键词仍能抽出来', () => {
  const r = deriveStopwords(TECH_QA, { domain: 'tech', thresholds: { tech: 3.5 } });
  const words = rank(TECH_QA[0], { stopwords: r.stopwords, top: 6 }).map((x) => x.word);
  for (const w of ['接口', '超时', '重试']) assert.ok(words.includes(w), w);
});
test('未配领域退回全局并放宽', () => {
  const r = deriveStopwords(TECH_QA, { domain: 'tech', thresholds: { global: 2.5 } });
  assert.equal(r.fallback, true);
  assert.ok(r.threshold > 2.5);
  assert.deepEqual(r.stopwords, []);
});
test('配了领域阈值就不算兜底', () => {
  const r = deriveStopwords(TECH_QA, { domain: 'tech', thresholds: { tech: 3.5, global: 2.5 } });
  assert.equal(r.fallback, false);
  assert.equal(r.threshold, 3.5);
});
test('没有阈值可用时按语料规模估', () => {
  const r = deriveStopwords(COMPLAINTS, { domain: 'support' });
  assert.equal(r.fallback, true);
  assert.ok(r.threshold >= thresholdFor(COMPLAINTS.length));
});

test('五个词全在停用词表里要报错', () => {
  const r = audit(['那个', '就是', '已经', '请问', '谢谢'], ['那个', '就是', '已经', '请问', '谢谢']);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'all_stopwords');
  assert.equal(r.stopwordCount, 5);
});
test('有能用的词就通过', () => {
  const r = audit([{ word: '退款' }, { word: '那个' }], ['那个']);
  assert.equal(r.ok, true);
  assert.deepEqual(r.usable, ['退款']);
});
test('空结果不算通过', () => {
  assert.equal(audit([], ['那个']).reason, 'empty');
});

