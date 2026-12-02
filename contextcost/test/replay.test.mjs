import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeTrace, replay, lcg } from '../src/replay.mjs';
import { DEFAULT_CONFIG } from '../src/config.mjs';

test('LCG 同种子序列一致（重放确定性的底座）', () => {
  const a = lcg(7), b = lcg(7);
  const sa = Array.from({ length: 10 }, a), sb = Array.from({ length: 10 }, b);
  assert.deepEqual(sa, sb);
});

test('合成流量可复现：同参数两次生成完全相同', () => {
  assert.deepEqual(makeTrace(10, { seed: 1 }), makeTrace(10, { seed: 1 }));
});

test('同一串请求重放两次，resultHash 完全一致', () => {
  const trace = makeTrace(30, { seed: 42 });
  const r1 = replay(trace, DEFAULT_CONFIG);
  const r2 = replay(trace, DEFAULT_CONFIG);
  assert.equal(r1.resultHash, r2.resultHash);
  assert.deepEqual(r1.totals, r2.totals);
});

test('逐请求成本估算两次重放逐项相等', () => {
  const trace = makeTrace(15);
  const r1 = replay(trace, DEFAULT_CONFIG);
  const r2 = replay(trace, DEFAULT_CONFIG);
  for (let i = 0; i < r1.results.length; i++) {
    assert.equal(r1.results[i].managedCost, r2.results[i].managedCost);
    assert.equal(r1.results[i].envelope.high, r2.results[i].envelope.high);
  }
});

test('治理后单请求输入显著低于全文基线', () => {
  // 大语料复现「整份文档塞进上下文」的场景：全文远超窗口，预算裁剪必须砍掉大半
  const trace = makeTrace(20, { chunkCount: 40 });
  const { totals } = replay(trace, DEFAULT_CONFIG);
  const managed = totals.managedInputTokens / totals.requests;
  const baseline = totals.baselineInputTokens / totals.requests;
  assert.ok(managed < baseline * 0.5, `managed ${managed} vs baseline ${baseline}`);
});

test('每条请求的成本点估计都在 ±20% 包络内', () => {
  const trace = makeTrace(10);
  const { results } = replay(trace, DEFAULT_CONFIG);
  for (const r of results) {
    assert.ok(r.envelope.low <= r.managedCost);
    assert.ok(r.managedCost <= r.envelope.high);
  }
});

test('缓存命中率与升档率都是合法比率', () => {
  const { totals } = replay(makeTrace(25), DEFAULT_CONFIG);
  assert.ok(totals.tokenHitRate >= 0 && totals.tokenHitRate <= 1);
  assert.ok(totals.escalationRate >= 0 && totals.escalationRate <= 1);
});

test('存在升档请求（合成流量预置约 15% 不达标）', () => {
  const { totals } = replay(makeTrace(40), DEFAULT_CONFIG);
  assert.ok(totals.escalations > 0);
});
