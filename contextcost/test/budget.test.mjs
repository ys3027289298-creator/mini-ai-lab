import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateTokens, inputBudget, fitBlocks, referenceDensity, scoreHistory,
  sliceByCount, sliceByBudget, compareSlicers, lexicalOverlap,
} from '../src/budget.mjs';

test('token 估算：中文每字 1，英文 4 字符约 1', () => {
  assert.equal(estimateTokens('你好世界'), 4);
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateTokens(''), 0);
});

test('输入预算 = 上限 - 最大输出 - 系统提示 - 余量', () => {
  const r = inputBudget({ contextWindow: 200000, maxOutput: 8000, systemTokens: 1000, margin: 2000 });
  assert.equal(r.inputBudget, 189000);
});

test('预算不足时返回 0 而不是负数', () => {
  const r = inputBudget({ contextWindow: 100, maxOutput: 80, systemTokens: 30, margin: 20 });
  assert.equal(r.inputBudget, 0);
});

test('超预算时按优先级丢弃，用户问题（高优先级）必留', () => {
  const r = fitBlocks([
    { id: 'u', kind: 'user', text: '问题', priority: 100 },
    { id: 'c1', kind: 'knowledge', text: 'x'.repeat(200), priority: 10 },
    { id: 'c2', kind: 'knowledge', text: 'y'.repeat(200), priority: 9 },
  ], 60);
  assert.ok(r.blocks.some((b) => b.id === 'u'));
  assert.ok(r.dropped.length >= 1);
  assert.equal(r.over, undefined);
  assert.ok(r.used <= 60);
});

test('利用率在 0~1 之间', () => {
  const r = fitBlocks([{ id: 'a', text: '短', priority: 1 }], 100);
  assert.ok(r.utilization >= 0 && r.utilization <= 1);
});

test('指代密度：含指代词的历史轮次得分更高', () => {
  const dense = referenceDensity({ text: '按刚才那个方案改' }, '方案怎么调整');
  const plain = referenceDensity({ text: '今天天气不错适合出门散步' }, '方案怎么调整');
  assert.ok(dense > plain);
});

test('全砍历史的反例：指代词轮次仍被打分保留，而非按轮数一刀切', () => {
  const history = [
    { id: 'h1', text: '无关的闲聊内容关于天气和周末安排' },
    { id: 'h2', text: '按刚才那个参数继续调优模型' },
  ];
  const scored = scoreHistory(history, '继续调整参数');
  const ref = scored.find((h) => h.id === 'h2');
  const other = scored.find((h) => h.id === 'h1');
  assert.ok(ref.priority > other.priority);
});

test('词面重叠在 0~1', () => {
  assert.equal(lexicalOverlap('', 'anything'), 0);
  assert.ok(lexicalOverlap('模型 成本 预算', '成本 预算 优化') > 0);
});

test('固定条数切片正好取 K 条且按相关度', () => {
  const chunks = [
    { id: 'a', text: '甲', score: 0.1 }, { id: 'b', text: '乙', score: 0.9 },
    { id: 'c', text: '丙', score: 0.5 }, { id: 'd', text: '丁', score: 0.2 },
  ];
  const r = sliceByCount(chunks, 2);
  assert.equal(r.length, 2);
  assert.deepEqual(r.map((c) => c.id).sort(), ['b', 'c']);
});

test('token 预算切片绝不超限', () => {
  const chunks = Array.from({ length: 8 }, (_, i) => ({
    id: 'c' + i, text: '字'.repeat(100), score: i / 8,
  }));
  const r = sliceByBudget(chunks, 250);
  const used = r.reduce((a, c) => a + estimateTokens(c.text) + 4, 0);
  assert.ok(used <= 250);
});

test('两种切片都返回利用率与召回损失，并给出确定性选择', () => {
  const chunks = Array.from({ length: 10 }, (_, i) => ({
    id: 'c' + i, text: '字'.repeat(40 + i * 30), score: (10 - i) / 10,
  }));
  const r = compareSlicers(chunks, { limit: 300, k: 3 });
  assert.ok(['tokenBudget', 'fixedCount'].includes(r.choice));
  assert.ok(r.fixedCount.utilization >= 0 && r.tokenBudget.recallLoss >= 0);
});
