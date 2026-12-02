
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCitations, extractMarkers, validateMarkers, linkify, splitSentences, annotatedCoverage, dropUnannotated, isAnchored, anchoring, policyFor, checkCitation, citationSignature, sameCitations, CITATION_POLICIES } from '../src/cite.mjs';

const chunks = [
  { id: 'c1', source: 'https://a.com/1', text: 'alpha beta gamma', paragraph: 1 },
  { id: 'c2', source: 'https://b.com/2', text: 'delta epsilon', paragraph: 2 },
];

test('按使用顺序编号', () => {
  const r = buildCitations(chunks, ['c2', 'c1']);
  assert.equal(r[0].id, 'c2');
  assert.equal(r[0].index, 1);
});
test('引用不存在的片段被跳过', () => {
  assert.equal(buildCitations(chunks, ['zzz']).length, 0);
});
test('片段带截断摘要', () => {
  assert.ok(buildCitations(chunks, ['c1'])[0].snippet.length > 0);
});

test('提取标记去重排序', () => {
  assert.deepEqual(extractMarkers('a[2] b[1] c[2]'), [1, 2]);
});
test('无标记返回空', () => {
  assert.deepEqual(extractMarkers('plain'), []);
});

test('标记与引用一致通过', () => {
  const cites = buildCitations(chunks, ['c1', 'c2']);
  assert.equal(validateMarkers('x[1] y[2]', cites).ok, true);
});
test('引用越界被检出', () => {
  const cites = buildCitations(chunks, ['c1']);
  const r = validateMarkers('x[5]', cites);
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, [5]);
});
test('未使用的引用被列出', () => {
  const cites = buildCitations(chunks, ['c1', 'c2']);
  assert.deepEqual(validateMarkers('x[1]', cites).unused, [2]);
});

test('链接化替换 marker', () => {
  const cites = buildCitations(chunks, ['c1']);
  assert.ok(linkify('see [1]', cites).includes('https://a.com/1'));
});
test('未知 marker 原样保留', () => {
  assert.equal(linkify('see [9]', []), 'see [9]');
});

test('引用落到具体段落', () => {
  const c = buildCitations(chunks, ['c1'])[0];
  assert.equal(c.loc.paragraph, 1);
  assert.equal(isAnchored(c), true);
});
test('只有来源没有段落的引用不算锚定', () => {
  const c = buildCitations([{ id: 'x', source: 'u', text: 't' }], ['x'])[0];
  assert.equal(isAnchored(c), false);
});
test('有精确字符区间的也算锚定', () => {
  assert.equal(isAnchored({ loc: { start: 0, end: 10 } }), true);
  assert.equal(isAnchored({ loc: { start: 10, end: 10 } }), false);
});
test('锚定比例', () => {
  const a = anchoring([{ id: 'a', loc: { paragraph: 1 } }, { id: 'b', loc: {} }]);
  assert.equal(a.ok, false);
  assert.equal(a.ratio, 0.5);
  assert.deepEqual(a.missing, ['b']);
});

test('按句切分', () => {
  assert.equal(splitSentences('第一句[1]。第二句[2]。').length, 2);
});
test('标注覆盖率 = 有标注句数 / 总句数', () => {
  const r = annotatedCoverage('政策A是这样[1]。政策B是那样。第三句[2]。');
  assert.equal(r.total, 3);
  assert.equal(r.annotated, 2);
  assert.ok(Math.abs(r.ratio - 2 / 3) < 1e-9);
});
test('没标注的句子被列出', () => {
  const r = annotatedCoverage('有标注[1]。没标注。');
  assert.equal(r.uncited.length, 1);
  assert.ok(r.uncited[0].startsWith('没标注'));
});
test('空回答覆盖率为 0', () => {
  assert.equal(annotatedCoverage('').ratio, 0);
  assert.equal(annotatedCoverage('').total, 0);
});
test('生成时约束：标注不出来的内容不输出', () => {
  assert.equal(dropUnannotated('有标注[1]。没标注。'), '有标注[1]。');
});

test('政策用途按严格引用', () => {
  assert.deepEqual(policyFor('policy'), CITATION_POLICIES.strict);
  assert.deepEqual(policyFor('政策咨询'), CITATION_POLICIES.strict);
  assert.deepEqual(policyFor('金额'), CITATION_POLICIES.strict);
  assert.deepEqual(policyFor('法条'), CITATION_POLICIES.strict);
});
test('闲聊用途可以放宽', () => {
  assert.deepEqual(policyFor('smalltalk'), CITATION_POLICIES.relaxed);
});
test('未知用途走标准', () => {
  assert.deepEqual(policyFor('unknown'), CITATION_POLICIES.standard);
});
test('严格用途缺标注就整段重生成', () => {
  const cites = buildCitations(chunks, ['c1']);
  const r = checkCitation('政策是这样[1]。还有一句没标注。', cites, { purpose: 'policy' });
  assert.equal(r.regenerate, true);
  assert.ok(r.minAnnotated > 0.66);
});
test('阈值由可接受的无依据比例定出', () => {
  const cites = buildCitations(chunks, ['c1']);
  const r = checkCitation('a[1]。b[1]。c。', cites, { acceptableUnsupported: 0.5, policy: { minAnnotated: 0, requireAnchor: false } });
  assert.equal(r.minAnnotated, 0.5);
  assert.equal(r.ok, true);
});
test('无依据比例超阈值就重生成', () => {
  const cites = buildCitations(chunks, ['c1']);
  const r = checkCitation('a[1]。b。c。', cites, { acceptableUnsupported: 0.3, policy: { minAnnotated: 0, requireAnchor: false } });
  assert.equal(r.regenerate, true);
});
test('全标注且段落锚定通过', () => {
  const cites = buildCitations(chunks, ['c1']);
  const r = checkCitation('政策是这样[1]。', cites, { purpose: 'policy' });
  assert.equal(r.ok, true);
});
test('标注都指向段落才算严格通过', () => {
  const cites = buildCitations([{ id: 'x', source: 'u', text: 't' }], ['x']);
  const r = checkCitation('内容[1]。', cites, { purpose: 'policy' });
  assert.equal(r.ok, false);
  assert.equal(r.anchor.ok, false);
});
test('引用了不存在的编号触发重生成', () => {
  const cites = buildCitations(chunks, ['c1']);
  assert.equal(checkCitation('x[9]。', cites, { purpose: 'policy' }).regenerate, true);
});

test('同样引用签名一致', () => {
  const a = buildCitations(chunks, ['c1', 'c2']);
  const b = buildCitations(chunks, ['c1', 'c2']);
  assert.equal(sameCitations(a, b), true);
});
test('引用变了签名不同', () => {
  const a = buildCitations(chunks, ['c1']);
  const b = buildCitations(chunks, ['c2']);
  assert.equal(sameCitations(a, b), false);
});
