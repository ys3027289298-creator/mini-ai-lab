
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  jaccard,
  keepEntities,
  extractNumbers,
  parseChineseNumber,
  numberRetention,
  similarity,
  similarityGate,
  CONTENT_KINDS,
  REWRITE_SIMILARITY_FLOOR,
  NEGATION_WORDS,
  findNegations,
  keepNegation,
  validateRewrite,
  rewriteWithValidation,
} from '../src/paraphrase.mjs';

// ---------- 中文数字抽取：三点二倍不能当成没有数字 ----------

test('中文小数“三点二”归一化为 3.2', () => {
  assert.equal(parseChineseNumber('三点二'), 3.2);
  assert.equal(parseChineseNumber('零点五'), 0.5);
  assert.equal(parseChineseNumber('三点二五'), 3.25);
});

test('中文整数按位值解析', () => {
  assert.equal(parseChineseNumber('十二'), 12);
  assert.equal(parseChineseNumber('二十'), 20);
  assert.equal(parseChineseNumber('三百'), 300);
  assert.equal(parseChineseNumber('一万两千'), 12000);
});

test('“三点二倍”抽出 3.2，“数倍”抽不出数字', () => {
  const a = extractNumbers('原文是三点二倍');
  assert.equal(a.length, 1);
  assert.equal(a[0].raw, '三点二');
  assert.equal(a[0].value, 3.2);
  assert.deepEqual(extractNumbers('写成数倍'), []);
});

test('阿拉伯数字与中文数字混排时跳过单位“万”', () => {
  const nums = extractNumbers('合同金额为 100 万元');
  assert.deepEqual(nums.map((n) => n.raw), ['100']);
});

// ---------- 第一条校验：数字保留率必须百分之百 ----------

test('叙事原例：三点二倍写成数倍，数字丢失被指出', () => {
  const r = numberRetention('原文性能是三点二倍', '改写后性能提升数倍');
  assert.equal(r.total, 1);
  assert.equal(r.kept, 0);
  assert.equal(r.rate, 0);
  assert.equal(r.ok, false);
  assert.equal(r.missing[0].raw, '三点二');
});

test('中文数字改写成阿拉伯数字同值算保留', () => {
  const r = numberRetention('三点二倍', '提升到 3.2 倍');
  assert.equal(r.ok, true);
  assert.equal(r.rate, 1);
  assert.deepEqual(r.missing, []);
});

test('阿拉伯数字保留口径与旧 keepEntities 一致', () => {
  assert.equal(numberRetention('共 3 项', '一共 3 个').ok, true);
  const r = numberRetention('共 3 项', '一共几个');
  assert.equal(r.ok, false);
  assert.equal(r.missing[0].raw, '3');
  assert.deepEqual(keepEntities('共 3 项', '一共几个').missing, ['3']);
});

test('保留率是保留个数除以原数字个数，部分丢失即不达标', () => {
  const r = numberRetention('数量 3 和 7', '只有 3');
  assert.equal(r.total, 2);
  assert.equal(r.kept, 1);
  assert.equal(r.rate, 0.5);
  assert.equal(r.ok, false); // 规则要求必须百分之百
});

test('原文没有数字时保留率视为 1，校验通过', () => {
  assert.equal(numberRetention('没有数字的句子', '改写后的句子').ok, true);
});

// ---------- 第二条校验：相似度低于 0.25 等于重写，下限按内容性质 ----------

test('新相似度对空格分词用例与 jaccard 同口径', () => {
  assert.equal(similarity('a b', 'a b'), 1);
  assert.equal(similarity('a', 'b'), 0);
  assert.equal(similarity('a b c d e', 'a b c x y'), jaccard('a b c d e', 'a b c x y'));
});

test('阈值红线是 0.25，恰好等于不算“低于”', () => {
  assert.equal(REWRITE_SIMILARITY_FLOOR, 0.25);
  const boundary = similarityGate('a b', 'a x y'); // Jaccard = 1/4 = 0.25
  assert.equal(boundary.score, 0.25);
  assert.equal(boundary.ok, true);
  const below = similarityGate('a b c d e f', 'a b x y z w'); // 2/10 = 0.2
  assert.equal(below.ok, false);
  assert.equal(below.reason, 'too_different');
});

test('中文整段重写低于 0.25 被拦', () => {
  const g = similarityGate('本合同项下的违约金为合同总金额的百分之五', '违约金很高');
  assert.ok(g.score < 0.25);
  assert.equal(g.ok, false);
  assert.equal(g.reason, 'too_different');
});

test('合同类下限高于营销类，容忍度不同', () => {
  assert.ok(CONTENT_KINDS.contract.minSimilarity > CONTENT_KINDS.marketing.minSimilarity);
  assert.equal(CONTENT_KINDS.marketing.minSimilarity, 0.25);
  // 忠实的合同改写：字面重合 0.5，合同下限 0.5 恰好通过
  const goodContract = ['合同约定甲方应于三十日内支付全部款项', '合同约定甲方需在30天内付清全部款项'];
  assert.equal(similarityGate(...goodContract, { kind: 'contract' }).ok, true);
  // 营销改写重合 0.32：营销下限 0.25 放行，合同下限不放行
  const marketing = ['新款车型续航提升三倍，充电十分钟行驶三百公里', '新款续航达到原来的3倍，充电10分钟可跑300公里'];
  assert.equal(similarityGate(...marketing, { kind: 'marketing' }).ok, true);
  // 同一对在合同下限 0.5 下不放行，说明类型阈值确实不同
  assert.equal(similarityGate(...marketing, { kind: 'contract' }).ok, false);
});

test('否定被改没的句子相似度可以够，相似度校验单独放行', () => {
  const pair = ['甲方不得擅自转包本合同项下的全部义务', '甲方可以将本合同义务转包给第三方'];
  const g = similarityGate(...pair, { kind: 'marketing' });
  assert.ok(g.score >= 0.25);
  assert.equal(g.ok, true); // 它的问题不在改动过大，而在否定丢失
});

test('minSimilarity 可覆盖类型默认值', () => {
  const g = similarityGate('a b c', 'a x y', { minSimilarity: 0.1 });
  assert.equal(g.ok, true);
  assert.equal(g.floor, 0.1);
});

// ---------- 第三条校验：否定词保留，词表要覆盖得全 ----------

test('否定词表覆盖常见否定标记', () => {
  for (const w of ['不', '没', '没有', '无', '未', '非', '勿', '莫', '别', '并非', '并不', '绝不', '毫不', '尚未', '从未', '禁止']) {
    assert.ok(NEGATION_WORDS.includes(w), `否定词表缺少 ${w}`);
  }
});

test('findNegations 最长匹配，“没有”不被拆成单字', () => {
  const hits = findNegations('他没有到场');
  assert.deepEqual(hits.map((h) => h.word), ['没有']);
});

test('叙事原例：否定改没一律退回', () => {
  const r = keepNegation('此条款不支持退款', '此条款支持退款');
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, ['不']);
});

test('残留另一个否定词救不回被删掉的关键否定', () => {
  // 句子通顺、相似度够，但“不支持”的否定被改没，只剩“无理由”的“无”
  const r = keepNegation('本产品不支持七天无理由退货', '本产品支持七天无理由退货');
  assert.equal(r.ok, false);
  assert.ok(r.missing.includes('不'));
});

test('否定保留时通过；原文无否定时空过', () => {
  // 结果换了否定说法但仍含原否定字（不支持 -> 不能），逐词核对通过
  assert.equal(keepNegation('本条款不支持退款', '本条款不能退款').ok, true);
  const kept = keepNegation('本条款不支持退款', '本条款不支持退款');
  assert.equal(kept.ok, true);
  assert.deepEqual(kept.missing, []);
  assert.equal(keepNegation('普通陈述句', '改写后的陈述句').ok, true);
});

test('原文用多字否定词、结果换成不含同字的否定词，保守拦截', () => {
  // “不能”改成“无法”语义上是否定保留，但词表逐词核对认不出同一个标记；
  // 这种情况交给重试/退回原文，方向安全（宁可不改写，也不放否定丢失）
  const r = keepNegation('我们不能接受这个条款', '我们无法接受这个条款');
  assert.equal(r.ok, false);
  assert.ok(r.missing.includes('不能'));
});

test('假朋友词里的单字不算否定（非常/未来/别人）', () => {
  assert.deepEqual(findNegations('这款产品非常划算').map((h) => h.word), []);
  assert.deepEqual(findNegations('未来的规划').map((h) => h.word), []);
  assert.deepEqual(findNegations('交给别人处理').map((h) => h.word), []);
  // 同句里真正的否定仍然要认
  assert.deepEqual(findNegations('未来三天未到货').map((h) => h.word), ['未']);
});

// ---------- 三条校验合一：返回前全部跑完，失败项带问题分类 ----------

test('头条坏例只挂数字一条，分类为改丢信息', () => {
  const r = validateRewrite('该设备性能达到三点二倍', '该设备性能提升了数倍');
  assert.equal(r.ok, false);
  assert.equal(r.failures.length, 1);
  assert.equal(r.failures[0].check, 'numbers');
  assert.equal(r.failures[0].category, 'lost_information');
});

test('三条全坏时三条失败都返回，分类对齐审核台账', () => {
  const r = validateRewrite(
    '合同金额为 100 万元，甲方不得转包',
    '这份协议的价款很高，乙方可以交给别人做',
  );
  assert.equal(r.ok, false);
  assert.deepEqual(r.failures.map((f) => f.check).sort(), ['negation', 'numbers', 'similarity']);
  const cats = Object.fromEntries(r.failures.map((f) => [f.check, f.category]));
  assert.equal(cats.numbers, 'lost_information');
  assert.equal(cats.similarity, 'over_edited');
  assert.equal(cats.negation, 'factual_error');
});

test('合同类忠实改写端到端通过三条校验', () => {
  const r = validateRewrite(
    '合同约定甲方应于三十日内支付全部款项',
    '合同约定甲方需在30天内付清全部款项',
    { kind: 'contract' },
  );
  assert.equal(r.ok, true, JSON.stringify(r.failures));
  assert.equal(r.checks.numbers.rate, 1);
  assert.equal(r.checks.similarity.ok, true);
  assert.equal(r.checks.negation.ok, true);
});

test('营销类数字齐全但措辞大改，相似度红线放行、其余通过', () => {
  const r = validateRewrite(
    '新款车型续航提升三倍，充电十分钟行驶三百公里',
    '新款续航达到原来的3倍，充电10分钟可跑300公里',
    { kind: 'marketing' },
  );
  assert.equal(r.ok, true, JSON.stringify(r.failures));
});

// ---------- 重试与兜底：不过就重试，两次不行退回原文 ----------

test('首次不过、重试通过：采用改写结果并记录两次尝试', () => {
  const original = '该设备性能达到三点二倍';
  const good = '该设备性能达到 3.2 倍';
  let calls = 0;
  const rewrite = (text, attempt) => {
    calls++;
    assert.equal(text, original);
    assert.equal(attempt, calls);
    return calls === 1 ? '性能提升数倍' : good;
  };
  const out = rewriteWithValidation(rewrite, original);
  assert.equal(calls, 2);
  assert.equal(out.ok, true);
  assert.equal(out.source, 'rewrite');
  assert.equal(out.text, good);
  assert.equal(out.attempts, 2);
  assert.deepEqual(out.history.map((h) => h.ok), [false, true]);
});

test('两次重试仍不过：退回原文，共尝试三次', () => {
  const original = '该设备性能达到三点二倍';
  let calls = 0;
  const rewrite = () => {
    calls++;
    return '性能提升数倍'; // 永远丢数字
  };
  const out = rewriteWithValidation(rewrite, original);
  assert.equal(calls, 3); // 首次 + 两次重试
  assert.equal(out.ok, false);
  assert.equal(out.source, 'original');
  assert.equal(out.fellBack, true);
  assert.equal(out.text, original);
  assert.equal(out.attempts, 3);
  assert.equal(out.history.length, 3);
  assert.ok(out.report.failures.some((f) => f.check === 'numbers'));
});

test('maxAttempts=1 时不重试，失败直接退回原文', () => {
  let calls = 0;
  const out = rewriteWithValidation(() => { calls++; return '数倍'; }, '三点二倍', { maxAttempts: 1 });
  assert.equal(calls, 1);
  assert.equal(out.fellBack, true);
  assert.equal(out.text, '三点二倍');
});

test('改写函数抛错也计入尝试，三次后兜底原文', () => {
  let calls = 0;
  const out = rewriteWithValidation(() => { calls++; throw new Error('model 500'); }, '原文');
  assert.equal(calls, 3);
  assert.equal(out.text, '原文');
  assert.equal(out.source, 'original');
  assert.ok(out.history.every((h) => h.error));
});

test('同一输入重放两次结果完全一致（无随机）', () => {
  const original = '合同金额 100 万元，不得转包';
  const good = '合同金额为 100 万元，甲方不得转包';
  const make = () => rewriteWithValidation(
    (t, attempt) => (attempt === 1 ? '价款很高' : good),
    original,
  );
  const a = make();
  const b = make();
  assert.equal(a.source, 'rewrite');
  assert.equal(a.attempts, 2);
  assert.deepEqual(b, a);
});
