
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixedChunks, paragraphChunks, coverage } from '../src/chunk.mjs';

test('定长切分覆盖全文', () => {
  const chunks = fixedChunks('a'.repeat(250), { size: 100, overlap: 20 });
  assert.equal(chunks[chunks.length - 1].end, 250);
});
test('重叠让相邻块共享内容', () => {
  const chunks = fixedChunks('abcdefghij', { size: 4, overlap: 2 });
  assert.equal(chunks[0].text, 'abcd');
  assert.equal(chunks[1].text, 'cdef');
});
test('非法参数返回空', () => {
  assert.deepEqual(fixedChunks('abc', { size: 0 }), []);
});
test('重叠不小于块长返回空', () => {
  assert.deepEqual(fixedChunks('abc', { size: 10, overlap: 10 }), []);
});
test('按段落切', () => {
  const r = paragraphChunks('aa\n\nbb', { maxLen: 100 });
  assert.equal(r.length, 1);
});
test('超长段落按句子切', () => {
  const r = paragraphChunks('a'.repeat(50) + '。' + 'b'.repeat(50), { maxLen: 60 });
  assert.ok(r.length >= 2);
});
test('空文本返回空数组', () => {
  assert.deepEqual(paragraphChunks('', { maxLen: 10 }), []);
});
test('覆盖率为 1', () => {
  const chunks = fixedChunks('x'.repeat(100), { size: 20, overlap: 5 });
  assert.equal(coverage('x'.repeat(100), chunks, { size: 20 }).covered, 1);
});
test('无重叠时重复率为 0', () => {
  const chunks = fixedChunks('x'.repeat(100), { size: 20, overlap: 0 });
  assert.equal(coverage('x'.repeat(100), chunks, {}).duplicateRatio, 0);
});
test('有重叠时重复率为正', () => {
  const chunks = fixedChunks('x'.repeat(100), { size: 20, overlap: 5 });
  assert.ok(coverage('x'.repeat(100), chunks, {}).duplicateRatio > 0);
});

// ---------- 语义切分 ----------
import {
  splitSentences, paragraphSpans, isHeading, semanticChunks, semanticPlan,
  similarityDrops, costUpperBound, shouldRunSemantic, boundaryF1, rankByRatio, compareStrategies,
} from '../src/chunk.mjs';

// 每句一个正交向量：用于证明纯向量模式会拆散相邻条目
function orthogonalEmbed(sentences) {
  return (t) => {
    const i = sentences.findIndex((s) => s.text.startsWith(t.slice(0, 6)) || t.startsWith(s.text.slice(0, 6)));
    const v = new Array(sentences.length).fill(0);
    v[i >= 0 ? i : 0] = 1;
    return v;
  };
}

// 主题向量：同主题余弦 1，跨主题 0
function topicEmbed(t) {
  return [t.includes('检索') ? 1 : 0, t.includes('缓存') ? 1 : 0];
}

const API_DOC = [
  '# 接口一',
  'GET /a 查询。参数 page。',
  '## 接口二',
  'POST /b 创建。body JSON。',
  '# 接口三',
  'DELETE /c。需要鉴权。',
].join('\n');

test('句子切分保留原文偏移', () => {
  const s = splitSentences('甲。乙！丙？');
  assert.deepEqual(s.map((x) => x.text), ['甲。', '乙！', '丙？']);
  assert.equal('甲。乙！丙？'.slice(s[1].start, s[1].end), '乙！');
});
test('小数点不断句', () => {
  assert.deepEqual(splitSentences('值约 3.14。').map((x) => x.text), ['值约 3.14。']);
});
test('换行单独断句', () => {
  const s = splitSentences('# 标题\n正文一句。');
  assert.deepEqual(s.map((x) => x.text), ['# 标题', '正文一句。']);
});
test('空文本没有句子', () => {
  assert.deepEqual(splitSentences(''), []);
});
test('段落切分保留偏移且忽略空段', () => {
  const p = paragraphSpans('aa\n\nbb\n\n\n\ncc');
  assert.deepEqual(p.map((x) => x.text), ['aa', 'bb', 'cc']);
  assert.equal('aa\n\nbb\n\n\n\ncc'.slice(p[2].start, p[2].end), 'cc');
});
test('标题识别含中文层级', () => {
  assert.equal(isHeading('# 标题'), true);
  assert.equal(isHeading('## 小节'), true);
  assert.equal(isHeading('第一章 总则'), true);
  assert.equal(isHeading('正文内容。'), false);
  assert.equal(isHeading('  # 缩进标题'), true);
});

test('短文档按结构成块，不调用向量', () => {
  let calls = 0;
  const plan = semanticPlan(API_DOC, { embed: (t) => { calls++; return t.length ? [t.length] : []; }, maxLen: 1000 });
  assert.equal(calls, 0);
  assert.equal(plan.chunks.length, 3);
  assert.ok(plan.chunks[0].text.includes('GET /a'));
});
test('结构标记优先，相邻条目留在同一块', () => {
  const plan = semanticPlan(API_DOC, { maxLen: 1000 });
  assert.deepEqual(plan.boundaries, [3, 6]);
  assert.equal(plan.chunks[0].reason, 'heading');
});
test('纯向量模式会把相邻条目拆散', () => {
  const plan = semanticPlan(API_DOC, { maxLen: 1000, minLen: 1, structure: false });
  assert.ok(plan.chunks.length > 3);
});
test('超长段落按句子相似度骤降断开', () => {
  const doc = [
    '检索主题的文档说明。'.repeat(4),
    '缓存主题的文档说明。'.repeat(4),
  ].join('');
  const plan = semanticPlan(doc, { embed: topicEmbed, maxLen: 50, minLen: 10 });
  assert.equal(plan.chunks.length, 2);
  assert.equal(plan.chunks[0].reason, 'semantic');
  assert.ok(plan.chunks[0].text.endsWith('检索主题的文档说明。'));
  assert.ok(plan.chunks[1].text.startsWith('缓存主题的文档说明。'));
});
test('粒度下限防止切得过碎', () => {
  const doc = ['检索主题的知识库文档说明。'.repeat(4), '缓存主题的知识库文档说明。'.repeat(4)].join('');
  const plan = semanticPlan(doc, { embed: topicEmbed, maxLen: 50, minLen: 60 });
  assert.equal(plan.chunks.some((c) => c.reason === 'semantic'), false);
});
test('没有任何内容块超过块长上限', () => {
  const doc = [
    '检索主题的知识库文档说明。'.repeat(4),
    '缓存主题的知识库文档说明。'.repeat(4),
    '部署主题的知识库文档说明。'.repeat(4),
  ].join('');
  const plan = semanticPlan(doc, { embed: topicEmbed, maxLen: 30, minLen: 5 });
  for (const c of plan.chunks) assert.ok(c.end - c.start <= 30, c.text);
});
test('单句超长（整页表格）按字符硬切', () => {
  const doc = 'a'.repeat(95);
  const plan = semanticPlan(doc, { maxLen: 10, minLen: 1 });
  assert.equal(plan.chunks.length, 10);
  assert.ok(plan.chunks.every((c) => c.hard));
  assert.equal(plan.chunks.at(-1).end, 95);
});
test('语义切分覆盖全文', () => {
  const doc = '第一句。第二句。第三句。第四句。第五句。';
  const chunks = semanticChunks(doc, { maxLen: 20, minLen: 1 });
  assert.equal(coverage(doc, chunks, {}).covered, 1);
});
test('同样文档切两次边界一致', () => {
  const opts = { maxLen: 50, minLen: 10 };
  assert.deepEqual(semanticChunks(API_DOC, opts), semanticChunks(API_DOC, opts));
});
test('空文档安全', () => {
  const plan = semanticPlan('', {});
  assert.deepEqual(plan.chunks, []);
  assert.equal(plan.stats.sentences, 0);
});

test('代价上界为句子数乘维度乘单次乘加开销', () => {
  // 嵌入 n 句 + 相邻扫描 n−1 对，合起来 2n·d
  const cold = costUpperBound(1000, 768, { maddCost: 1e-9 });
  assert.equal(cold.madds, 1536000);
  assert.ok(Math.abs(cold.seconds - 1.536e-3) < 1e-15);
  const warm = costUpperBound(1000, 768, { maddCost: 1e-9, includeEmbedding: false });
  assert.equal(warm.madds, 768000);
});
test('上界低于阈值才做语义切分', () => {
  const fast = shouldRunSemantic({ sentences: 1000, dims: 768, maddCost: 1e-9, budgetMs: 100, queriesPerSec: 10 });
  assert.equal(fast.thresholdMs, 10);
  assert.equal(fast.allowed, true);
  const slow = shouldRunSemantic({ sentences: 1000, dims: 768, maddCost: 1e-9, budgetMs: 0.5, queriesPerSec: 1 });
  assert.equal(slow.allowed, false);
});
test('含向量计算的统计不超过上界', () => {
  const plan = semanticPlan('检索主题的知识库文档说明。'.repeat(4) + '缓存主题的知识库文档说明。'.repeat(4),
    { embed: topicEmbed, maxLen: 50, minLen: 10, maddCost: 1e-9 });
  const bound = costUpperBound(plan.stats.oversizeSentences, plan.stats.dims, { maddCost: 1e-9 });
  assert.ok(plan.stats.vectorMadds <= bound.madds);
  // 实际上界贴着实测：误差在两成以内
  assert.ok(plan.stats.vectorMadds / bound.madds >= 0.8);
});

test('向量相似度骤降处返回边界', () => {
  const drops = similarityDrops([[1, 0], [1, 0], [0, 1], [0, 1]], { dropRatio: 0.35, similarityFloor: 0.55 });
  assert.deepEqual(drops, [2]);
});
test('相似度低于下限也算边界', () => {
  const drops = similarityDrops([[1, 0], [1, 0.1], [0.3, 0.7]], { dropRatio: 10, similarityFloor: 0.55 });
  assert.deepEqual(drops, [2]);
});

test('边界 F1 完全命中', () => {
  assert.deepEqual(boundaryF1([3, 6], [3, 6]), { precision: 1, recall: 1, f1: 1 });
});
test('边界 F1 允许一位漂移', () => {
  assert.equal(boundaryF1([4, 6], [3, 6], { tolerance: 1 }).f1, 1);
  assert.equal(boundaryF1([4, 6], [3, 6], { tolerance: 0 }).f1, 0.5);
});
test('无边界时安全', () => {
  assert.deepEqual(boundaryF1([], []), { precision: 1, recall: 1, f1: 1 });
  assert.equal(boundaryF1([1], []).f1, 0);
});

test('按质量提升与额外代价之比排序', () => {
  const r = rankByRatio([
    { name: 'vector', gain: 0.1, extraCost: 1 },
    { name: 'hybrid', gain: 0.1, extraCost: 0.5 },
  ]);
  assert.equal(r[0].name, 'hybrid');
  assert.equal(r[0].ratio, 0.2);
});
test('零额外代价且正增益排最前', () => {
  const r = rankByRatio([
    { name: 'vector', gain: 0.1, extraCost: 1 },
    { name: 'hybrid', gain: 0.1, extraCost: 0 },
  ]);
  assert.equal(r[0].name, 'hybrid');
  assert.equal(r[0].ratio, Infinity);
});

test('基线不含首段前的空白', () => {
  const r = compareStrategies('\n\n甲。\n\n乙。', {});
  assert.deepEqual(r.baseline.boundaries, [1]);
});
test('两方案对照选中混合方案', () => {
  const sentences = splitSentences(API_DOC);
  const r = compareStrategies(API_DOC, {
    reference: [3, 6],
    embed: orthogonalEmbed(sentences),
    maxLen: 1000,
    minLen: 1,
  });
  assert.equal(r.schemes.length, 2);
  assert.equal(r.choice, 'hybrid');
  assert.equal(r.schemes.find((s) => s.name === 'hybrid').quality, 1);
  // 混合方案边界质量更高且不花额外向量：比值无穷好
  assert.equal(r.schemes.find((s) => s.name === 'hybrid').extraCost, 0);
  assert.ok(r.schemes.find((s) => s.name === 'hybrid').ratio > r.schemes.find((s) => s.name === 'vector').ratio);
});
