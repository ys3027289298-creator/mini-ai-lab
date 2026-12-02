import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  scoreComplexity, route, qualityGate, tierCost, breakEvenEscalation, callWithEscalation,
} from '../src/router.mjs';

const tiers = [
  { name: 'lite', rank: 1, maxComplexity: 2, inputPrice: 0.0005, outputPrice: 0.0015 },
  { name: 'pro', rank: 2, maxComplexity: 5, inputPrice: 0.003, outputPrice: 0.015 },
  { name: 'max', rank: 3, maxComplexity: 99, inputPrice: 0.015, outputPrice: 0.075 },
];

test('复杂度：多步 + 代码 + 分析类请求分数高', () => {
  const simple = scoreComplexity('确认一下');
  const hard = scoreComplexity('1. 复现 2. 定位 3. 修复\n```python\ndef f():\n  pass\n``` 分析并比较两个方案');
  assert.ok(hard > simple);
});

test('路由选最便宜的够用档位', () => {
  const r = route('确认一下就行', tiers);
  assert.equal(r.tier.name, 'lite');
  const r2 = route('分析这个复杂系统的瓶颈并比较三种方案的取舍，1. 2. 3. 还要看代码 ```x```', tiers);
  assert.ok(['pro', 'max'].includes(r2.tier.name));
});

test('质量门：太短不达标', () => {
  assert.equal(qualityGate('短', { minLen: 20 }).pass, false);
  assert.equal(qualityGate('这是一段长度足够的完整回答内容包含结论与依据说明足够长').pass, true);
});

test('盈亏阈值 e* = 1 - C_lo/C_hi，落在 (0,1)', () => {
  const be = breakEvenEscalation(tiers[0], tiers[2], { inputTokens: 1000, outputTokens: 200 });
  assert.ok(be.threshold > 0 && be.threshold < 1);
  // 升档率为 0 时低档必然更便宜
  assert.ok(be.cLo < be.cHi);
});

test('实际升档率低于阈值时，分级路由成本低于直接高档', () => {
  const be = breakEvenEscalation(tiers[0], tiers[2], { inputTokens: 1000, outputTokens: 200 });
  const e = 0.1; // 远低于阈值
  assert.ok(e < be.threshold);
  const expectedWithEscalation = be.cLo + e * be.cHi;
  assert.ok(expectedWithEscalation < be.cHi);
});

test('不达标触发一次升档，成本 = 低档 + 高档，且只升一次', () => {
  const r = callWithEscalation({
    query: '简单问题', historyDepth: 0, tiers, answer: '短',
    outputTokens: 100, inputTokens: 500, gate: { minLen: 20 },
  });
  assert.equal(r.escalated, true);
  assert.equal(r.trace.length, 2);
  const expected = tierCost(tiers[0], { inputTokens: 500, outputTokens: 100 }) +
    tierCost(tiers[1], { inputTokens: 500, outputTokens: 100 });
  assert.ok(Math.abs(r.cost - expected) < 1e-12);
});

test('达标不升档，只付低档成本', () => {
  const r = callWithEscalation({
    query: '简单问题', historyDepth: 0, tiers,
    answer: '这是一段长度足够的完整回答内容包含结论与依据说明',
    outputTokens: 100, inputTokens: 500, gate: { minLen: 20 },
  });
  assert.equal(r.escalated, false);
  assert.equal(r.finalTier, 'lite');
});
