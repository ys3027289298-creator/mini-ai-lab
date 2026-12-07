// 端到端冒烟校验：把审核复盘里的关键数字与规则跑一遍，任何一条不符就非零退出。
// 运行：node paraphrase/verify.mjs
import assert from 'node:assert/strict';
import {
  validateRewrite,
  rewriteWithValidation,
  numberRetention,
  keepNegation,
  similarityGate,
} from './src/paraphrase.mjs';
import { auditSnapshot, buildBatch, validationCoverage } from './src/audit.mjs';

// 审核台账：500 抽审、87 不合格；51 改丢信息、22 改动过大、14 事实错误
const audit = auditSnapshot({
  sampled: 500,
  invalid: 87,
  categories: { lost_information: 51, over_edited: 22, factual_error: 14 },
  automatedChecks: ['numbers'],
  requiredChecks: ['numbers', 'similarity', 'negation'],
});
assert.equal(audit.defectRate, 0.174, '不合格率应为 87/500 = 0.174');
assert.equal(audit.categoryTotal, 87, '三类问题合计应为 87');
assert.equal(audit.ledgerBalanced, true);
assert.equal(audit.coverage.cheng, 3, '上线时只自动化一条，覆盖率应为三成');
assert.equal(
  validationCoverage(['numbers', 'similarity', 'negation'], ['numbers', 'similarity', 'negation']).ratio,
  1,
  '三条校验补齐后覆盖率应为 100%',
);

// 数字保留率必须百分之百：三点二倍 -> 数倍 必须被抓
const lostNumber = numberRetention('原文性能是三点二倍', '改写后性能提升数倍');
assert.equal(lostNumber.ok, false);
assert.equal(lostNumber.missing[0].raw, '三点二');
assert.equal(numberRetention('三点二倍', '提升到 3.2 倍').ok, true, '中文数字转阿拉伯同值算保留');

// 相似度红线 0.25 与内容类型下限
assert.equal(similarityGate('a b', 'a x y').ok, true, '恰好 0.25 不应判低于');
assert.equal(similarityGate('a b c d e f', 'a b x y z w').ok, false, '0.2 低于红线');
assert.equal(
  similarityGate('新款车型续航提升三倍，充电十分钟行驶三百公里', '新款续航达到原来的3倍，充电10分钟可跑300公里', {
    kind: 'marketing',
  }).ok,
  true,
  '营销类允许大幅改写',
);
assert.equal(
  similarityGate('合同约定甲方应于三十日内支付全部款项', '合同约定甲方需在30天内付清全部款项', {
    kind: 'contract',
  }).ok,
  true,
  '合同类忠实改写应通过 0.5 下限',
);

// 否定被改没：即使句子通顺、相似度够，也要退回
const flipped = validateRewrite('本产品不支持七天无理由退货', '本产品支持七天无理由退货');
assert.equal(flipped.ok, false);
assert.ok(flipped.failures.some((f) => f.check === 'negation'));
assert.equal(keepNegation('此条款不支持退款', '此条款支持退款').ok, false);

// 三条校验合一的坏例：三个失败项、分类对齐台账
const allBad = validateRewrite(
  '合同金额为 100 万元，甲方不得转包',
  '这份协议的价款很高，乙方可以交给别人做',
);
assert.equal(allBad.failures.length, 3);
assert.deepEqual(
  Object.fromEntries(allBad.failures.map((f) => [f.check, f.category])),
  {
    numbers: 'lost_information',
    similarity: 'over_edited',
    negation: 'factual_error',
  },
);

// 重试两次不过退回原文；第一次坏、第二次好则采用改写
const fallback = rewriteWithValidation(() => '性能提升数倍', '该设备性能达到三点二倍');
assert.equal(fallback.source, 'original');
assert.equal(fallback.fellBack, true);
assert.equal(fallback.attempts, 3);

let calls = 0;
const retried = rewriteWithValidation(
  () => (++calls === 1 ? '性能提升数倍' : '该设备性能达到 3.2 倍'),
  '该设备性能达到三点二倍',
);
assert.equal(retried.source, 'rewrite');
assert.equal(retried.attempts, 2);
assert.equal(calls, 2);

// 抽样批次确定性
const batch = buildBatch(Array.from({ length: 10 }, (_, i) => i), 3);
assert.deepEqual(batch.indices, [0, 3, 6]);
assert.deepEqual(buildBatch(Array.from({ length: 10 }, (_, i) => i), 3).indices, batch.indices);

console.log('paraphrase verify OK');
console.log(
  JSON.stringify(
  {
    defectRate: audit.defectRate,
    categories: audit.categories.map((c) => `${c.key}=${c.count}`),
    coverageAtLaunch: `${audit.coverage.percent}%（${audit.coverage.cheng}成）`,
    retryFallbackAttempts: fallback.attempts,
    retrySuccessAttempts: retried.attempts,
    batchIndices: batch.indices,
  },
  null,
  2,
  ),
);
