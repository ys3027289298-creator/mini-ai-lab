
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateTokens, termsOf, relevanceScore, roundOfTurn, isIncompleteTurn, markTurnInterrupted,
  trimByRecency, rankTurns, selectByRelevance, assembleContext, renderContextText,
  stableStringify, contextFingerprint, evaluatePolicy, comparePolicies, choosePolicy,
  setRoundError, pruningReport, interruptReport,
} from '../src/context.mjs';
import { evaluateFields } from '../../fields/src/fields.mjs';
import { FIELD_CASES } from '../../fields/data/field-cases.mjs';
import { createSessionCache } from '../../cache/src/cache.mjs';
import { verifyRoundAnswer } from '../../cite/src/cite.mjs';
import { createTieredMemory } from '../../memory/src/memory.mjs';
import { FLAGSHIP, PRUNING_CASES, INTERRUPT_CASES } from '../data/dialogue-cases.mjs';

// ---------- 基础确定性 ----------
test('token 估算中文按字、英文约 0.25', () => {
  assert.equal(estimateTokens('你好'), 2);
  assert.equal(estimateTokens('abcd'), 1); // ceil(4*0.25)
});

test('分词含中文二元组与数字词', () => {
  const t = termsOf('青霉素7.2');
  assert.ok(t.includes('b:青霉'));
  assert.ok(t.includes('b:霉素'));
  assert.ok(t.includes('w:7.2'));
});

test('同一文本自相关高，完全无关文本低', () => {
  const a = relevanceScore('我对青霉素过敏', '我对青霉素过敏', { scenario: 'medical' });
  const b = relevanceScore('今天天气不错适合散步', '青霉素过敏能吃阿莫西林吗', { scenario: 'medical' });
  assert.ok(a > 0.8);
  assert.ok(b < 0.3);
});

test('药品类别桥接：阿莫西林问题能关联到青霉素过敏轮', () => {
  const bridge = relevanceScore('我有青霉素过敏史，阿莫西林也起过皮疹。', '能吃阿莫西林吗', { scenario: 'medical' });
  const noBridge = relevanceScore('我有青霉素过敏史，阿莫西林也起过皮疹。', '能吃阿莫西林吗', { scenario: 'generic' });
  assert.ok(bridge > noBridge + 0.2);
  assert.ok(bridge > 0.5);
});

test('无查询给中性分且不抛错', () => {
  assert.equal(relevanceScore('随便', ''), 0.5);
});

// ---------- 轮次状态与旧基线 ----------
test('轮次号缺省按位置', () => {
  assert.equal(roundOfTurn({ round: 9 }, 0), 9);
  assert.equal(roundOfTurn({}, 2), 3);
});

test('三种打断标记写法都识别为不完整', () => {
  assert.equal(isIncompleteTurn({ interrupted: true }), true);
  assert.equal(isIncompleteTurn({ complete: false }), true);
  assert.equal(isIncompleteTurn({ status: 'interrupted' }), true);
  assert.equal(isIncompleteTurn({ complete: true }), false);
});

test('markTurnInterrupted 保留半截话并打上 incomplete 标记', () => {
  const t = markTurnInterrupted({ round: 7, role: 'assistant', text: '完整文本' }, { partial: '半截…' });
  assert.equal(t.interrupted, true);
  assert.equal(t.complete, false);
  assert.equal(t.status, 'interrupted');
  assert.equal(t.text, '半截…');
});

test('旧策略 trimByRecency 只留最近 N 轮，第 1 轮在 30 轮时被丢', () => {
  const r = trimByRecency(FLAGSHIP.turns, 10);
  assert.equal(r.keptRounds[0], 20);
  assert.ok(r.droppedRounds.includes(1));
  assert.equal(r.trimmed, 19);
});

// ---------- 相关性选择 ----------
test('rankTurns 排除打断轮且同分按轮次稳定排序', () => {
  const turns = [
    { round: 1, text: '退款订单' },
    { round: 2, interrupted: true, complete: false, text: '退款订单的半截回答' },
    { round: 3, text: '退款订单' },
  ];
  const r = rankTurns(turns, '退款订单', { scenario: 'service' });
  assert.deepEqual(r.incompleteRounds, [2]);
  assert.deepEqual(r.ranked.map((x) => x.round), [1, 3]); // 同分轮次升序
});

test('selectByRelevance 取相关性 topK 并按原轮序返回', () => {
  const turns = [
    { round: 1, text: '青霉素过敏史' },
    { round: 2, text: '今天散步' },
    { round: 3, text: '阿莫西林能不能吃' },
  ];
  const r = selectByRelevance(turns, '阿莫西林', { topK: 2, scenario: 'medical' });
  assert.ok(r.selectedRounds.includes(3));
  assert.equal(r.selectedTurns.map((t) => t.round).join(','), r.selectedRounds.join(',')); // 已按轮序
});

test('minScore 过滤后零命中时按确定性先验退回最近轮', () => {
  const turns = [{ round: 1, text: '足球比赛' }, { round: 2, text: '牛肉面' }, { round: 3, text: '下雨' }];
  const r = selectByRelevance(turns, '高铁票查询', { topK: 2, minScore: 0.3 });
  assert.equal(r.fallbackUsed, true);
  assert.deepEqual(r.selectedRounds, [2, 3]);
});

test('setRoundError 集合误差口径', () => {
  const m = setRoundError([1, 2], [1, 3]);
  assert.equal(m.tp, 1);
  assert.equal(m.fp, 1);
  assert.equal(m.fn, 1);
  assert.ok(Math.abs(m.errorRate - 0.5) < 1e-9);
});

// ---------- 三条验收线（题目硬指标） ----------
test('验收线1：裁剪依据标注用例误差 ≤ 20%', () => {
  const r = pruningReport(PRUNING_CASES);
  assert.ok(r.errorRate <= 0.2, `裁剪误差 ${r.errorRate}: ${JSON.stringify(r.rows.map((x) => [x.name, x.errorRate]))}`);
});

test('验收线2：摘要字段标注用例误差 ≤ 20%（跨 fields 模块语料）', () => {
  const r = evaluateFields(FIELD_CASES);
  assert.ok(r.errorRate <= 0.2, `字段误差 ${r.errorRate}`);
});

test('验收线3：打断标记标注用例误差 ≤ 20%', () => {
  const r = interruptReport(INTERRUPT_CASES);
  assert.ok(r.errorRate <= 0.2, `打断误差 ${r.errorRate}: ${JSON.stringify(r.rows)}`);
});

// ---------- 旗舰端到端 ----------
test('旗舰：第1轮过敏史经相关性选轮进入上下文且带 [1] 引用编号', () => {
  const b = assembleContext({ ...FLAGSHIP });
  assert.ok(b.selectedRounds.includes(1));
  assert.ok(b.contextText.includes('[1]'));
  assert.ok(b.contextText.includes('青霉素过敏史'));
  assert.ok(b.messages.some((m) => m.content.startsWith('[1] ')));
});

test('旗舰：旧截断会丢第1轮而新管线不会（事故对比）', () => {
  const old = trimByRecency(FLAGSHIP.turns, 10);
  const now = assembleContext({ ...FLAGSHIP });
  assert.ok(old.droppedRounds.includes(1));
  assert.ok(now.selectedRounds.includes(1));
});

test('旗舰：第17轮打断被标记、排除语义关联、标记送达模型、半截话不泄漏', () => {
  const b = assembleContext({ ...FLAGSHIP });
  assert.deepEqual(b.incompleteRounds, [17]);
  assert.ok(!b.ranked.some((x) => x.round === 17));
  assert.ok(!b.selectedRounds.includes(17));
  assert.ok(b.notices[0].includes('第17轮'));
  assert.ok(b.contextText.includes('【打断标记·系统】'));
  assert.ok(b.messages.some((m) => m.role === 'system' && m.content.includes('第17轮')));
  assert.ok(!b.contextText.includes('我需要先跟你核对过敏史和当前用药'));
});

test('旗舰：被丢轮次生成字段摘要，保留血压/用药/体温等事实与轮次引用', () => {
  const b = assembleContext({ ...FLAGSHIP });
  assert.ok(b.summary.text.includes('硝苯地平'));
  assert.ok(b.summary.text.includes('138/86mmHg'));
  assert.ok(b.summary.text.includes('38.2℃'));
  assert.ok(b.summary.refs.includes(5) && b.summary.refs.includes(7) && b.summary.refs.includes(20));
  assert.ok(b.contextText.includes('字段摘要'));
});

test('旗舰：引用表与轮次一一对应且不含打断轮', () => {
  const b = assembleContext({ ...FLAGSHIP });
  const rounds = b.citations.map((c) => c.round);
  assert.ok(rounds.includes(1) && rounds.includes(28) && rounds.includes(29));
  assert.ok(!rounds.includes(17));
  assert.ok(b.citations.every((c) => c.label === `[${c.round}]`));
});

test('旗舰：模拟回答的合法/越界/失配引用都能核对', () => {
  const b = assembleContext({ ...FLAGSHIP });
  const ok = verifyRoundAnswer(
    '您有青霉素过敏史[1]，阿莫西林属于青霉素类，不能自行服用[1][28]。',
    b.citations, FLAGSHIP.turns,
  );
  assert.equal(ok.ok, true);
  const missing = verifyRoundAnswer('可以吃[99]。', b.citations, FLAGSHIP.turns);
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.missing, [99]);
  const unsupported = verifyRoundAnswer('过敏没关系[5]。', b.citations, FLAGSHIP.turns);
  assert.ok(unsupported.unsupported.includes(5));
});

// ---------- 重放确定性 ----------
test('同一段对话重放两次：完整 bundle 与指纹逐字节一致', () => {
  const b1 = assembleContext({ ...FLAGSHIP });
  const b2 = assembleContext({ ...FLAGSHIP });
  assert.equal(stableStringify(b1) === stableStringify(b2), true);
  assert.equal(contextFingerprint(b1), contextFingerprint(b2));
});

test('指纹只依赖模型可见内容，缓存命中标志不改变指纹', () => {
  const cache = createSessionCache({ now: () => 0, ttlMs: 1e9 });
  const b1 = assembleContext({ ...FLAGSHIP, summaryCache: cache });
  const b2 = assembleContext({ ...FLAGSHIP, summaryCache: cache }); // 第二次走缓存
  assert.equal(b1.summaryFromCache, false);
  assert.equal(b2.summaryFromCache, true);
  assert.equal(contextFingerprint(b1), contextFingerprint(b2));
});

// ---------- 会话摘要缓存集成（真实 cache 模块） ----------
test('会话缓存：首次生成、二次命中、TTL 过期重算、覆盖轮次前进后重算', () => {
  let t = 1000;
  const cache = createSessionCache({ ttlMs: 1000, now: () => t });
  const a = assembleContext({ sessionId: 's', ...FLAGSHIP, summaryCache: cache });
  assert.equal(a.summaryFromCache, false);
  const b = assembleContext({ sessionId: 's', ...FLAGSHIP, summaryCache: cache });
  assert.equal(b.summaryFromCache, true);
  assert.equal(b.summary.text, a.summary.text);
  t += 2000;
  const c = assembleContext({ sessionId: 's', ...FLAGSHIP, summaryCache: cache });
  assert.equal(c.summaryFromCache, false); // 已过期 → 重算

  const cache2 = createSessionCache({ now: () => 0, ttlMs: 1e9 });
  const small = [
    { round: 1, role: 'user', text: '我对青霉素过敏。' },
    { round: 2, role: 'user', text: '今天天气好。' },
  ];
  const x = assembleContext({ sessionId: 'x', turns: small, query: '青霉素', topK: 1, summaryCache: cache2 });
  assert.equal(x.summaryFromCache, false);
  const x2 = assembleContext({ sessionId: 'x', turns: small, query: '青霉素', topK: 1, summaryCache: cache2 });
  assert.equal(x2.summaryFromCache, true);
  const advanced = [...small, { round: 3, role: 'user', text: '我血压138/86mmHg。' }];
  const x3 = assembleContext({ sessionId: 'x', turns: advanced, query: '青霉素', topK: 1, summaryCache: cache2 });
  assert.equal(x3.summaryFromCache, false); // coversUpTo 从 2 前进到 3
  assert.ok(x3.summary.text.includes('138/86mmHg'));
});

// ---------- 跨会话长期记忆集成（真实 memory 模块） ----------
test('分层记忆：第1轮过敏史进长期，新会话召回并注入上下文', () => {
  const mem = createTieredMemory();
  const w = mem.remember(FLAGSHIP.turns[0].text, { sessionId: 'sess-A' });
  assert.equal(w.scope, 'long');
  mem.remember('我这次要退款，今天处理。', { sessionId: 'sess-A' });
  mem.endSession('sess-A');
  const recalled = mem.recall('阿莫西林能吃吗', { sessionId: 'sess-B' });
  assert.equal(recalled.length, 1);
  const b = assembleContext({
    ...FLAGSHIP,
    longTermFacts: recalled.map((r) => ({ text: r.text, source: '长期记忆' })),
  });
  assert.ok(b.contextText.includes('长期记忆'));
  assert.ok(b.contextText.includes('青霉素过敏'));
});

// ---------- 策略对照与选择 ----------
test('三条策略都产出成本与完整度指标，max_window 最贵', () => {
  const req = [{ terms: ['青霉素', '过敏'] }, { terms: ['阿莫西林'] }];
  const rel = evaluatePolicy('relevance', { turns: FLAGSHIP.turns, query: FLAGSHIP.query, scenario: 'medical', required: req });
  const sum = evaluatePolicy('summary', { turns: FLAGSHIP.turns, query: FLAGSHIP.query, scenario: 'medical', required: req });
  const big = evaluatePolicy('max_window', { turns: FLAGSHIP.turns, query: FLAGSHIP.query, scenario: 'medical', required: req });
  assert.ok(rel.tokens > 0 && sum.tokens > 0 && big.tokens > 0);
  assert.ok(big.tokens > rel.tokens);
  assert.equal(rel.completeness, 1);
  assert.equal(sum.completeness, 1);
  assert.equal(rel.similarityCalls, FLAGSHIP.turns.length - 1); // 1 个打断轮不参与
});

test('当前问题证据下相关性与摘要都达标，选成本更低的相关性', () => {
  const req = [{ terms: ['青霉素', '过敏'] }, { terms: ['阿莫西林'] }, { terms: ['皮疹'] }];
  const cmp = comparePolicies(
    { turns: FLAGSHIP.turns, query: FLAGSHIP.query, scenario: 'medical', topK: 6, keepRecent: 3, required: req },
    { policies: ['relevance', 'summary'] },
  );
  assert.equal(cmp.choice.choice, 'relevance');
  const rel = cmp.evaluations.find((e) => e.policy === 'relevance');
  const sum = cmp.evaluations.find((e) => e.policy === 'summary');
  assert.ok(rel.tokens < sum.tokens);
});

test('完整度门槛都不达标时退选完整度最高者，选择确定性', () => {
  const evals = [
    { policy: 'relevance', tokens: 100, completeness: 0.5 },
    { policy: 'summary', tokens: 50, completeness: 0.3 },
  ];
  const c1 = choosePolicy(evals, { completenessFloor: 0.8 });
  const c2 = choosePolicy([...evals].reverse(), { completenessFloor: 0.8 });
  assert.equal(c1.choice, 'relevance');
  assert.equal(c2.choice, 'relevance'); // 排序键确定性，与入参顺序无关
});

test('渲染文本包含引用规则说明与当前问题', () => {
  const text = renderContextText({ query: 'Q?', selectedTurns: [{ round: 1, role: 'user', text: '事实' }] });
  assert.ok(text.includes('[1] 用户：事实'));
  assert.ok(text.includes('【当前问题】Q?'));
  assert.ok(text.includes('引用编号'));
});

test('未知策略抛错', () => {
  assert.throws(() => evaluatePolicy('nope', { turns: [] }), /unknown policy/);
});
