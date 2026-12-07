
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  tokens, tokensByChar, tokensByWord, tf, tfFrom, norm, normalize, trim,
  assertUnitNorm, cosine, assertCosineRange, cosineChecked, validateStoredVector,
  auditVectors, encode, sameVector, assertDeterministic,
  similarity, tokenizerProfile, compareTokenizers,
  versionsMatch, assertVersions,
  createVectorStore, VectorizeError, DAY_MS,
} from '../src/vectorize.mjs';

// ---------- 分词 ----------

test('按非字母数字切', () => {
  assert.deepEqual(tokens('a,b c'), ['a', 'b', 'c']);
});
test('转小写', () => {
  assert.deepEqual(tokens('AB'), ['ab']);
});
test('中文不切碎', () => {
  assert.deepEqual(tokens('你好 世界'), ['你好', '世界']);
});
test('按字切：汉字逐字、英文按词', () => {
  assert.deepEqual(tokensByChar('你好 ab'), ['你', '好', 'ab']);
});
test('按词切：词典做最大匹配', () => {
  const dict = ['人工智能', '技术', '智能'];
  assert.deepEqual(tokensByWord('人工智能技术', dict), ['人工智能', '技术']);
});
test('按词切：词典外的汉字退回单字', () => {
  assert.deepEqual(tokensByWord('猫', ['汽车']), ['猫']);
});
test('按词切：英文按词不受词典影响', () => {
  assert.deepEqual(tokensByWord('vector search', []), ['vector', 'search']);
});

// ---------- 词频 ----------

test('词频相加为一', () => {
  const v = tf('a a b');
  assert.ok(Math.abs(Object.values(v).reduce((x, y) => x + y, 0) - 1) < 1e-9);
});

// ---------- 归一化：事故一 ----------

test('模长是平方和的平方根', () => {
  assert.equal(norm([3, 4]), 5);
});
test('归一化后长度为 1', () => {
  const v = normalize({ a: 3, b: 4 });
  assert.ok(Math.abs(norm(v) - 1) < 1e-9);
  assert.equal(v.a, 0.6);
  assert.equal(v.b, 0.8);
});
test('归一化不能除以平方和', () => {
  // 除以平方和（25）会得到模长 5/25 = 0.2，比正确结果小一个数量级；
  // 存量里这类向量的模长集中在 0.1~1 之间，长度差出两个数量级。
  const buggy = { a: 3 / 25, b: 4 / 25 };
  assert.ok(Math.abs(norm(buggy) - 0.2) < 1e-12);
  assert.throws(() => assertUnitNorm(buggy), /模长应为 1/);
});
test('零向量归一化仍为零', () => {
  assert.deepEqual(normalize({}), {});
  assert.deepEqual(normalize([0, 0]), [0, 0]);
});
test('单位向量通过写入断言', () => {
  assert.equal(assertUnitNorm(normalize({ a: 1, b: 2 })), true);
});
test('非单位向量被写入断言拒绝', () => {
  assert.throws(() => assertUnitNorm({ a: 3, b: 4 }), (e) => e.code === 'NON_UNIT_VECTOR');
});

// ---------- 余弦：事故二 ----------

test('相同文本相似度为一', () => {
  assert.equal(cosine(tf('a b'), tf('a b')).value, 1);
});
test('完全不同为零', () => {
  assert.equal(cosine(tf('a'), tf('b')).value, 0);
});
test('空向量为零', () => {
  assert.equal(cosine({}, { a: 1 }).value, 0);
});
test('相似度不超过一', () => {
  assert.ok(cosine(tf('a a b'), tf('a b b')).value <= 1);
});
test('非单位向量之间余弦仍在一以内', () => {
  // 模长都不为一也能算，但必须除以两个模长之积；裸点积会超过一。
  const a = { a: 3, b: 4 };
  const b = { a: 3, b: 4 };
  assert.equal(cosine(a, b).value, 1);
  // 裸点积是 25，若把点积当余弦就落在区间外
  assert.equal(cosineChecked(a, b).value, 1);
});
test('反向向量余弦为负', () => {
  const a = { x: 1, y: 0 };
  const b = { x: -1, y: 0 };
  assert.equal(cosine(a, b).value, -1);
});
test('余弦越界被断言拒绝', () => {
  assert.throws(() => assertCosineRange(25), (e) => e.code === 'COSINE_OUT_OF_RANGE');
  assert.throws(() => assertCosineRange(-1.2), (e) => e.code === 'COSINE_OUT_OF_RANGE');
  assert.throws(() => assertCosineRange(NaN), (e) => e.code === 'COSINE_OUT_OF_RANGE');
  assert.equal(assertCosineRange(1), 1);
  assert.equal(assertCosineRange(-1), -1);
});
test('写入时同时校验模长与余弦区间', () => {
  const v = normalize({ a: 1, b: 1 });
  assert.equal(validateStoredVector(v, [{ a: 1, b: 0 }]), true);
  assert.throws(() => validateStoredVector({ a: 1, b: 1 }), (e) => e.code === 'NON_UNIT_VECTOR');
});
test('存量审计能查出错误向量', () => {
  const good = { id: 'g', vec: normalize({ a: 1, b: 1 }) };
  const bad = { id: 'b', vec: { a: 3 / 25, b: 4 / 25 } };
  const r = auditVectors([good, bad]);
  assert.equal(r.ok, false);
  assert.deepEqual(r.bad.map((x) => [x.id, x.reason]), [['b', 'non_unit_norm']]);
  assert.equal(auditVectors([good]).ok, true);
});
test('余弦区间内的存量审计通过', () => {
  const r = auditVectors([
    { id: 'a', vec: normalize({ x: 1 }) },
    { id: 'b', vec: normalize({ y: 1 }) },
  ]);
  assert.equal(r.ok, true);
});

// ---------- 编码与确定性 ----------

test('编码结果为单位向量并带版本', () => {
  const r = encode('a b', { modelVersion: 'm1', rulesVersion: 'r1' });
  assert.ok(Math.abs(norm(r.vec) - 1) < 1e-9);
  assert.equal(r.modelVersion, 'm1');
  assert.equal(r.rulesVersion, 'r1');
});
test('同一段文本编码两次得到同样向量', () => {
  assert.equal(sameVector(encode('a b').vec, encode('a b').vec), true);
  assert.equal(sameVector(encode('a b').vec, encode('a c').vec), false);
  assert.equal(assertDeterministic(tokens, ['a b', '你好 世界', '']), true);
});
test('分词含随机成分会被确定性检查抓住', () => {
  let i = 0;
  const flaky = () => [String(i++)];
  assert.throws(
    () => assertDeterministic(flaky, ['x']),
    (e) => e.code === 'NON_DETERMINISTIC',
  );
});

// ---------- 分词路线选择：事故三 ----------

test('同义词组在按字切下相似度虚高', () => {
  const charProfile = tokenizerProfile(tokensByChar, {
    synonyms: [['汽车', '轿车']],
    unrelated: [['苹果', '汽车']],
  });
  // 汽车=汽/车，轿车=轿/车，共享「车」使余弦为 0.5；按词切成整词后余弦为 1 且无关词仍为 0
  assert.equal(charProfile.intra, 0.5);
  assert.equal(charProfile.inter, 0);
  // 同义词收敛到规范词后，按词切下同义词相似度为 1
  const wordProfile = tokenizerProfile((t) => tokensByWord(t, { 汽车: '汽车', 轿车: '汽车' }), {
    synonyms: [['汽车', '轿车']],
    unrelated: [['苹果', '汽车']],
  });
  assert.equal(wordProfile.intra, 1);
});
test('按词切的分离度优于按字切', () => {
  const data = {
    synonyms: [['汽车', '轿车'], ['电脑', '计算机']],
    unrelated: [['苹果', '汽车'], ['电脑', '天气']],
  };
  const lexicon = { 汽车: '汽车', 轿车: '汽车', 电脑: '电脑', 计算机: '电脑' };
  const r = compareTokenizers(data, { lexicon });
  assert.equal(r.winner, 'word');
  assert.equal(r.unsuitable, 'char');
  assert.equal(r.word.intra, 1);
  assert.ok(r.synonymGap < 0); // 按字切的同义词相似度更低，但这不说明它更好
});
test('没有词典时按词切退化为按字切', () => {
  const data = { synonyms: [['汽车', '轿车']], unrelated: [] };
  const r = compareTokenizers(data, { lexicon: [] });
  assert.equal(r.char.intra, r.word.intra);
});
test('两种切法的同义词相似度差被记录下来', () => {
  const data = { synonyms: [['汽车', '轿车']], unrelated: [['苹果', '汽车']] };
  const r = compareTokenizers(data, { lexicon: { 汽车: '汽车', 轿车: '汽车' } });
  // 按字切 0.5，按词切（收敛到规范词）1.0
  assert.equal(r.char.intra, 0.5);
  assert.equal(r.word.intra, 1);
  assert.equal(r.gap, 0.5);
});
test('分离度相同则不判定哪种切法不适合', () => {
  const r = compareTokenizers({ synonyms: [['甲乙']], unrelated: [['丙丁']] }, { lexicon: [] });
  assert.equal(r.winner, null);
  assert.equal(r.unsuitable, null);
  assert.equal(r.gap, 0);
});
test('截断后重新归一化，模长仍为一', () => {
  const v = normalize({ a: 3, b: 1, c: 2 });
  const t = trim(v, 2);
  assert.deepEqual(Object.keys(t).sort(), ['a', 'c']);
  assert.ok(Math.abs(norm(t) - 1) < 1e-9);
});
test('维数不超上限', () => {
  assert.equal(Object.keys(trim({ a: 1, b: 2, c: 3 }, 2)).length, 2);
});

// ---------- 版本 ----------
test('模型与规则都一致才算版本匹配', () => {
  assert.equal(versionsMatch({ modelVersion: 'm', rulesVersion: 'r' }, { modelVersion: 'm', rulesVersion: 'r' }), true);
  assert.equal(versionsMatch({ modelVersion: 'm', rulesVersion: 'r' }, { modelVersion: 'm2', rulesVersion: 'r' }), false);
  assert.equal(versionsMatch({ modelVersion: 'm', rulesVersion: 'r' }, { modelVersion: 'm', rulesVersion: 'r2' }), false);
  assert.equal(versionsMatch(null, { modelVersion: 'm', rulesVersion: 'r' }), false);
});
test('版本不一致时断言给出两个版本号', () => {
  assert.throws(
    () => assertVersions({ modelVersion: 'm1', rulesVersion: 'r1' }, { modelVersion: 'm2', rulesVersion: 'r1' }),
    (e) => e.code === 'VERSION_MISMATCH' && e.message.includes('model=m1') && e.message.includes('model=m2'),
  );
});

// ---------- 向量库与索引：事故四 ----------

function makeStore(opts = {}) {
  return createVectorStore({ modelVersion: 'm1', rulesVersion: 'r1', now: () => 1000, ...opts });
}

test('写入后检索到自身且分数为一', () => {
  const s = makeStore();
  s.put('d1', '汽车 维修');
  assert.equal(s.buildIndex({ at: 1000 }).ok, true);
  const r = s.search('汽车 维修');
  assert.equal(r.ok, true);
  assert.deepEqual(r.hits.map((x) => x.id), ['d1']);
  assert.equal(r.hits[0].score, 1);
});
test('写入时断言模长和余弦区间', () => {
  const s = makeStore();
  s.put('d1', 'a b');
  const rec = s.get('d1');
  assert.ok(Math.abs(norm(rec.vec) - 1) < 1e-9);
  assert.equal(s.audit().ok, true);
});
test('没有索引时检索被拒', () => {
  const s = makeStore();
  s.put('d1', 'a');
  assert.deepEqual(s.search('a'), { ok: false, reason: 'no_index' });
});
test('规则变了需要全量重算', () => {
  const s = makeStore();
  s.put('d1', '汽车');
  s.setRules('r2', { tokenizer: tokensByChar });
  const status = s.recomputeNeeded();
  assert.equal(status.need, true);
  assert.deepEqual(status.stale, ['d1']);
});
test('旧版本向量存在时拒绝建索引', () => {
  const s = makeStore();
  s.put('d1', '汽车');
  s.setRules('r2', { tokenizer: tokensByChar });
  const built = s.buildIndex({ at: 1000 });
  assert.equal(built.ok, false);
  assert.equal(built.reason, 'stale_vectors');
});
test('全量重算后可以建索引且旧索引作废', () => {
  const s = makeStore();
  s.put('d1', '汽车');
  assert.equal(s.buildIndex({ at: 1000 }).ok, true);
  s.setRules('r2', { tokenizer: tokensByChar });
  const r = s.recomputeAll({ at: 2000 });
  assert.equal(r.recomputed, 1);
  assert.equal(r.indexInvalidated, true);
  assert.equal(s.indexInfo, null);
  assert.equal(s.buildIndex({ at: 2000 }).ok, true);
  assert.equal(s.search('汽车').ok, true);
});
test('重算前检索因索引版本不一致被拒', () => {
  const s = makeStore();
  s.put('d1', '汽车');
  s.buildIndex({ at: 1000 });
  s.setRules('r2', { tokenizer: tokensByChar });
  const r = s.search('汽车');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'version_mismatch');
  assert.equal(r.expected.rulesVersion, 'r2');
  assert.equal(r.got.rulesVersion, 'r1');
});
test('模型变了同样要全量重算，未重算前检索被拒', () => {
  const s = makeStore();
  s.put('d1', 'a');
  s.buildIndex({ at: 1000 });
  s.setModel('m2');
  assert.equal(s.recomputeNeeded().need, true);
  assert.equal(s.search('a').ok, false);
  assert.equal(s.search('a').reason, 'version_mismatch');
  s.recomputeAll({ at: 2000 });
  assert.equal(s.buildIndex({ at: 2000 }).ok, true);
  assert.equal(s.search('a').ok, true);
});
test('索引由定时任务每天构建一次', () => {
  const s = makeStore();
  assert.deepEqual(s.indexDue(1000), { due: true, reason: 'no_index' });
  s.buildIndex({ at: 1000 });
  assert.equal(s.indexDue(1000 + DAY_MS - 1).due, false);
  assert.deepEqual(s.indexDue(1000 + DAY_MS), { due: true, reason: 'interval' });
});
test('版本变化时定时任务立即判定需要重建', () => {
  const s = makeStore();
  s.buildIndex({ at: 1000 });
  s.setModel('m2');
  assert.equal(s.indexDue(1000).due, true);
  assert.equal(s.indexDue(1000).reason, 'version_changed');
});
test('新文档只增量写入时不改变旧向量版本', () => {
  const s = makeStore();
  s.put('d1', 'a');
  s.put('d2', 'b');
  assert.equal(s.recomputeNeeded().need, false);
  assert.equal(s.indexInfo, null);
});
test('索引落后于新写入文档时给出待建数量', () => {
  const s = makeStore();
  s.put('d1', 'a');
  s.buildIndex({ at: 1000 });
  s.put('d2', 'b');
  assert.equal(s.indexInfo.pending, 1);
});
test('检索结果受 k 限制', () => {
  const s = makeStore();
  s.put('d1', 'a b');
  s.put('d2', 'a c');
  s.put('d3', 'x y');
  s.buildIndex({ at: 1000 });
  assert.equal(s.search('a b', { k: 2 }).hits.length, 2);
});
test('前端声明版本不一致时检索被拒', () => {
  const s = makeStore();
  s.put('d1', '汽车');
  s.buildIndex({ at: 1000 });
  // 前端编码器版本与索引不一致：两边互不兼容的向量，结果同样不能用
  const r = s.search('汽车', { client: { modelVersion: 'm2', rulesVersion: 'r1' } });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'client_version_mismatch');
  // 版本一致时可以检索
  assert.equal(s.search('汽车', { client: { modelVersion: 'm1', rulesVersion: 'r1' } }).ok, true);
});
test('版本缺失时构造被拒绝', () => {
  assert.throws(() => createVectorStore({ modelVersion: 'm1' }), (e) => e.code === 'MISSING_VERSION');
  assert.throws(() => createVectorStore({ rulesVersion: 'r1' }), (e) => e.code === 'MISSING_VERSION');
});
test('错误都是带 code 的 VectorizeError', () => {
  const e = new VectorizeError('X', 'msg');
  assert.equal(e.name, 'VectorizeError');
  assert.equal(e.code, 'X');
});
