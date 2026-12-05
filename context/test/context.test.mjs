
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  countUnits,
  countError,
  splitStructure,
  relevance,
  selectSections,
  applyPolicy,
  rollHistory,
  planStrategy,
} from '../src/context.mjs';

// ---------- 1. 分语言计数 ----------
test('计数 = 汉字数*1 + 其他字符数*0.25', () => {
  const r = countUnits('合同abc');
  assert.equal(r.cjk, 2);
  assert.equal(r.other, 3);
  assert.equal(r.total, 2 + 3 * 0.25);
});

test('纯汉字每字一个单位', () => {
  assert.equal(countUnits('你好世界').total, 4);
});

test('空白不计入', () => {
  assert.equal(countUnits('a b\tc').total, 0.75);
});

test('空文本为 0', () => {
  assert.deepEqual(countUnits(''), { cjk: 0, other: 0, total: 0 });
});

test('字符数/2 旧法对纯中文低估约一半，误差远超两成', () => {
  const text = '甲'.repeat(100);
  assert.equal(countUnits(text).total, 100);
  assert.ok(countError(text) > 0.2);
});

// ---------- 2. 按结构切分 ----------
const contract = [
  '第一章 总则',
  '本合同由双方签订。',
  '第二章 付款',
  '甲方应按期付款。',
  '第三章 违约责任',
  '违约方承担全部损失。',
].join('\n');

test('合同按章节切分且不切碎条款', () => {
  const secs = splitStructure(contract);
  assert.equal(secs.length, 3);
  assert.equal(secs[0].title, '第一章 总则');
  assert.ok(secs[2].text.includes('违约责任'));
});

test('代码按函数边界切分', () => {
  const code = 'function foo() {\n  return 1;\n}\nexport function bar() {\n  return 2;\n}\n';
  const secs = splitStructure(code);
  assert.equal(secs.filter((s) => s.kind === 'function').length, 2);
});

test('无结构标记时退回按段落切', () => {
  const secs = splitStructure('段落一内容\n\n段落二内容');
  assert.equal(secs.length, 2);
  assert.equal(secs[0].kind, 'paragraph');
});

test('空文本返回空数组', () => {
  assert.deepEqual(splitStructure(''), []);
});

// ---------- 3. 相关度选段 ----------
test('命中查询词的段相关度高于无关段', () => {
  const secs = splitStructure(contract);
  const pay = secs.find((s) => s.text.includes('付款'));
  const generic = secs.find((s) => s.text.includes('总则'));
  assert.ok(relevance(pay.text, '付款时间') > relevance(generic.text, '付款时间'));
});

test('无查询时给中性分，保证可复现', () => {
  assert.equal(relevance('任意内容', ''), 0.5);
});

test('预算内按相关度贪心选段并报告丢弃数', () => {
  const secs = splitStructure(contract);
  const r = selectSections(secs, '违约 损失', { budget: 30 });
  assert.ok(r.sections.some((s) => s.text.includes('违约责任')));
  assert.ok(r.dropped >= 1);
  assert.ok(r.used <= 30);
});

test('同一份文档重放两次切分结果一致', () => {
  const a = selectSections(splitStructure(contract), '付款', { budget: 20 });
  const b = selectSections(splitStructure(contract), '付款', { budget: 20 });
  assert.deepEqual(a.sections.map((s) => s.index), b.sections.map((s) => s.index));
  assert.deepEqual(splitStructure(contract), splitStructure(contract));
});

// ---------- 4. 按任务类型定策略 ----------
test('总结类无条件保留首尾，哪怕与查询无关', () => {
  const secs = splitStructure(contract);
  const r = applyPolicy(secs, '完全无关的查询词', { task: 'summarize', budget: 100 });
  const idx = r.sections.map((s) => s.index);
  assert.ok(idx.includes(0));
  assert.ok(idx.includes(secs.length - 1));
  assert.equal(r.policy, 'summarize');
});

test('问答类不强制保留首段，只留相关段', () => {
  const secs = splitStructure(contract);
  const r = applyPolicy(secs, '违约', { task: 'qa', budget: 100 });
  assert.equal(r.policy, 'qa');
  assert.ok(!r.sections.map((s) => s.index).includes(0) || r.sections.length === secs.length);
});

// ---------- 5. 滚动压缩与净收益 ----------
test('历史超过保留轮次时压缩，摘要加近期原文为压缩后总量', () => {
  const msgs = ['第一轮内容', '第二轮内容', '第三轮内容', '第四轮内容', '第五轮内容'];
  const r = rollHistory(msgs, { keepRecent: 3, summaryUnits: 2 });
  assert.equal(r.compressed, true);
  assert.equal(r.recent.length, 3);
  assert.equal(r.older.length, 2);
  assert.equal(r.after, r.summaryUnits + r.recent.reduce((a, m) => a + m.units, 0));
  assert.ok(r.saved > 0);
});

test('摘要比原文还长时净收益为负，不压缩', () => {
  const msgs = ['第一轮内容', '第二轮内容', '第三轮内容', '第四轮内容'];
  const r = rollHistory(msgs, { keepRecent: 2, summaryUnits: 1000 });
  assert.equal(r.compressed, false);
  assert.ok(r.saved <= 0);
});

test('轮次不超过保留数时原样返回', () => {
  const msgs = ['甲', '乙', '丙'];
  const r = rollHistory(msgs, { keepRecent: 3 });
  assert.equal(r.compressed, false);
  assert.equal(r.after, r.before);
});

// ---------- 6. 塞满 vs 分段的方案排序 ----------
test('放得下时一次性塞满，零损失、一次调用', () => {
  const p = planStrategy({ docUnits: 100, limit: 500, sysUnits: 50, segUnits: 60 });
  assert.equal(p.choice.kind, 'oneshot');
  assert.equal(p.choice.loss, 0);
  assert.equal(p.choice.calls, 1);
});

test('分段的信息损失随段数累积，调用次数等于段数', () => {
  const p = planStrategy({ docUnits: 300, limit: 100, sysUnits: 10, segUnits: 100, lossPerSegment: 0.1 });
  assert.equal(p.sections, 3);
  const seg = p.options.find((o) => o.kind === 'segmented');
  assert.equal(seg.calls, 3);
  assert.equal(seg.loss, 0.2);
});

test('系统提示重复量 = 段数 * 提示长度，超过正文且文档超限时切换为自定位', () => {
  const p = planStrategy({ docUnits: 300, limit: 100, sysUnits: 100, segUnits: 60 });
  assert.equal(p.sections, 5);
  assert.equal(p.repeatOverhead, 500);
  assert.equal(p.switchToSelfLocate, true);
  assert.equal(p.choice.kind, 'self_locate');
});

test('文档放得下时即使重复开销超正文，oneshot 仍最优、不切自定位', () => {
  const p = planStrategy({ docUnits: 300, limit: 500, sysUnits: 100, segUnits: 60 });
  assert.equal(p.repeatOverhead, 500);
  assert.equal(p.switchToSelfLocate, false);
  assert.equal(p.choice.kind, 'oneshot');
});

test('重复开销未超正文时不产生自定位方案', () => {
  const p = planStrategy({ docUnits: 300, limit: 100, sysUnits: 10, segUnits: 100 });
  assert.equal(p.switchToSelfLocate, false);
  assert.ok(!p.options.some((o) => o.kind === 'self_locate'));
});

test('排序键为可行性、信息损失、调用次数依次比较', () => {
  const p = planStrategy({ docUnits: 400, limit: 120, sysUnits: 20, segUnits: 100, lossPerSegment: 0.05 });
  const kinds = p.options.map((o) => o.kind);
  assert.ok(kinds.includes('segmented'));
  // 全部方案里被选中的损失不大于其他可行方案
  for (const o of p.options) {
    if (o.fits) assert.ok(p.choice.loss <= o.loss);
  }
});
