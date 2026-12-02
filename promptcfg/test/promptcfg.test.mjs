
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  topicOverlap, detectContrary, findConflicts, findDuplicates,
  validateSnippets, injectSnippet, layout, assemble,
  rankStrategies, chooseStrategy,
} from '../src/promptcfg.mjs';

// ---------- 主题词重合度 ----------

test('显式主题词的 Jaccard 重合度', () => {
  const o = topicOverlap({ topics: ['篇幅', '格式'] }, { topics: ['篇幅', '推理'] });
  assert.ok(Math.abs(o - 1 / 3) < 1e-9);
});
test('主题词完全相同重合度为 1', () => {
  assert.equal(topicOverlap({ topics: ['x'] }, { topics: ['x'] }), 1);
});
test('两边都无主题词记 0', () => {
  assert.equal(topicOverlap({ text: '' }, { text: '' }), 0);
});
test('反义概念打标进主题集：简洁与完整共享篇幅概念', () => {
  const o = topicOverlap({ text: '回答要简洁' }, { text: '要给出完整推理' });
  assert.ok(o > 0);
});

// ---------- 结论相反 ----------

test('显式极性相反', () => {
  assert.equal(detectContrary({ polarity: 'pos' }, { polarity: 'neg' }).contrary, true);
});
test('同极性不相反', () => {
  assert.equal(detectContrary({ polarity: 'pos' }, { polarity: 'pos' }).contrary, false);
});
test('词典命中：简洁 vs 完整 属篇幅相反', () => {
  const r = detectContrary({ text: '回答要简洁' }, { text: '要给出完整推理' });
  assert.equal(r.contrary, true);
  assert.equal(r.concept, '篇幅');
});
test('同站一边不算相反', () => {
  assert.equal(detectContrary({ text: '保持简洁' }, { text: '尽量简洁' }).contrary, false);
});

// ---------- 冲突对 ----------

test('结构化规则对：重合超阈值且极性相反 => 冲突', () => {
  const rules = [
    { id: 'r1', topics: ['篇幅'], text: '', polarity: 'neg' },
    { id: 'r2', topics: ['篇幅'], text: '', polarity: 'pos' },
  ];
  const c = findConflicts(rules);
  assert.equal(c.length, 1);
  assert.deepEqual([c[0].a, c[0].b], ['r1', 'r2']);
  assert.ok(c[0].overlap > 0.5);
});
test('阈值是严格超过：等于阈值不报', () => {
  const rules = [
    { id: 'r1', topics: ['篇幅'], text: '', polarity: 'neg' },
    { id: 'r2', topics: ['篇幅'], text: '', polarity: 'pos' },
  ];
  assert.equal(findConflicts(rules, { threshold: 1 }).length, 0);
});
test('真实文本对：低阈值下简洁与完整推理被判冲突', () => {
  const rules = [
    { id: 'brief', text: '回答要简洁' },
    { id: 'reasoning', text: '要给出完整推理过程' },
  ];
  const c = findConflicts(rules, { threshold: 0.05 });
  assert.equal(c.length, 1);
  assert.equal(c[0].reason, 'lexicon');
});
test('七对矛盾全部扫出，背景规则不误伤', () => {
  const rules = [];
  for (let k = 1; k <= 7; k++) {
    rules.push({ id: `a${k}`, topics: [`t${k}`], text: '', polarity: 'neg' });
    rules.push({ id: `b${k}`, topics: [`t${k}`], text: '', polarity: 'pos' });
  }
  rules.push({ id: 'bg1', topics: ['背景'], text: '产品面向客服场景' });
  rules.push({ id: 'bg2', topics: ['背景'], text: '语气保持专业' });
  assert.equal(findConflicts(rules).length, 7);
});
test('不相反的高重合规则走查重而非冲突', () => {
  const rules = [
    { id: 'x1', topics: ['格式'], text: '', polarity: 'pos' },
    { id: 'x2', topics: ['格式'], text: '', polarity: 'pos' },
  ];
  assert.equal(findConflicts(rules).length, 0);
  const dup = findDuplicates(rules);
  assert.equal(dup.length, 1);
});

// ---------- 互斥片段与按需注入 ----------

test('同一意图挂两个片段 => 互斥校验失败', () => {
  const r = validateSnippets([
    { id: 's1', intents: ['退款'] },
    { id: 's2', intents: ['退款'] },
  ]);
  assert.equal(r.ok, false);
  assert.deepEqual(r.violations[0].ids, ['s1', 's2']);
});
test('意图不重叠 => 互斥校验通过', () => {
  const r = validateSnippets([
    { id: 's1', intents: ['退款'] },
    { id: 's2', intents: ['投诉'] },
  ]);
  assert.equal(r.ok, true);
});
test('命中意图注入对应片段', () => {
  const sn = injectSnippet([{ id: 's1', intents: ['退款'], text: '退款流程' }], '退款');
  assert.equal(sn.id, 's1');
});
test('未命中任何意图返回 null', () => {
  assert.equal(injectSnippet([{ id: 's1', intents: ['退款'], text: 'x' }], '查天气'), null);
});
test('多匹配时按 id 排序取第一个，保证可重放', () => {
  const snippets = [
    { id: 'z', intents: ['i'], text: 'z' },
    { id: 'a', intents: ['i'], text: 'a' },
  ];
  assert.equal(injectSnippet(snippets, 'i').id, 'a');
});

// ---------- 位置布局 ----------

test('强约束平分到头尾，背景信息留中间', () => {
  const rules = [
    { id: 'c1', strong: true, text: '格式一' },
    { id: 'c2', strong: true, text: '格式二' },
    { id: 'c3', strong: true, text: '格式三' },
    { id: 'c4', strong: true, text: '格式四' },
    { id: 'bg', text: '背景说明' },
  ];
  const { head, body, tail } = layout(rules);
  assert.equal(head.length, 2);
  assert.equal(tail.length, 2);
  assert.equal(body.length, 1);
  assert.equal(body[0].id, 'bg');
});
test('显式 tier 覆盖自动布局', () => {
  const { head, tail } = layout([
    { id: 'h', strong: true, tier: 'tail', text: 'x' },
  ]);
  assert.equal(tail[0].id, 'h');
  assert.equal(head.length, 0);
});
test('高优先级规则视为强约束', () => {
  const { head, body } = layout([
    { id: 'p', priority: 3, text: '强' },
    { id: 'w', priority: 1, text: '弱' },
  ]);
  assert.equal(head[0].id, 'p');
  assert.equal(body[0].id, 'w');
});

// ---------- 确定性拼装 ----------

test('拼装顺序：头 - 中间 - 注入片段 - 尾', () => {
  const r = assemble({
    rules: [
      { id: 'h', strong: true, text: '头部强约束' },
      { id: 'b', text: '背景' },
      { id: 't', strong: true, tier: 'tail', text: '尾部强约束' },
    ],
    snippets: [{ id: 's1', intents: ['退款'], text: '退款附加片段' }],
    intent: '退款',
  });
  assert.deepEqual(r.blocks.map((x) => x.id), ['h', 'b', 's1', 't']);
  assert.equal(r.injected, 's1');
  assert.equal(r.text, '头部强约束\n\n背景\n\n退款附加片段\n\n尾部强约束');
});
test('无命中意图时不注入片段', () => {
  const r = assemble({
    rules: [{ id: 'h', strong: true, text: 'h' }],
    snippets: [{ id: 's1', intents: ['退款'], text: 'x' }],
    intent: '闲聊',
  });
  assert.equal(r.injected, null);
  assert.equal(r.blocks.length, 1);
});
test('同一份配置重放两次，拼装结果完全一致', () => {
  const cfg = {
    rules: [
      { id: 'z', strong: true, text: 'z' },
      { id: 'a', strong: true, text: 'a' },
      { id: 'm', text: 'm' },
    ],
    snippets: [
      { id: 's2', intents: ['i'], text: '2' },
      { id: 's1', intents: ['i'], text: '1' },
    ],
    intent: 'i',
  };
  assert.deepEqual(assemble(cfg), assemble(structuredClone(cfg)));
});

// ---------- 维护方式选型 ----------

test('条目化配置冲突检出率更高 => 排第一', () => {
  const ranked = rankStrategies([
    { name: '整段文本', conflictDetectionRate: 0.4, maintenanceCost: 3 },
    { name: '条目化配置', conflictDetectionRate: 0.9, maintenanceCost: 6 },
  ]);
  assert.equal(ranked[0].name, '条目化配置');
  assert.equal(ranked[0].rank, 1);
});
test('检出率打平时维护成本低者优先', () => {
  assert.equal(chooseStrategy([
    { name: '贵', conflictDetectionRate: 0.8, maintenanceCost: 8 },
    { name: '省', conflictDetectionRate: 0.8, maintenanceCost: 2 },
  ]).name, '省');
});
test('空列表选型返回 null', () => {
  assert.equal(chooseStrategy([]), null);
});
