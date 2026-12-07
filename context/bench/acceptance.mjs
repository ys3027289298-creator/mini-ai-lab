//
// 上下文工程验收脚本：把题目给出的三条硬指标跑成可执行报告。
//   1) 裁剪依据误差 ≤ 20%   2) 摘要字段误差 ≤ 20%   3) 打断标记误差 ≤ 20%
//   4) 同一段对话重放两次，上下文（指纹）一致
//   5) 相关性裁剪 vs 摘要压缩：成本(token) 与信息完整度对照并给出选择
// 运行：node context/bench/acceptance.mjs   （不参与 node --test 发现）
//

import {
  assembleContext, contextFingerprint, pruningReport, interruptReport,
  comparePolicies, evaluatePolicy, trimByRecency, markTurnInterrupted, stableStringify,
} from '../src/context.mjs';
import { evaluateFields } from '../../fields/src/fields.mjs';
import { FIELD_CASES } from '../../fields/data/field-cases.mjs';
import { createSessionCache } from '../../cache/src/cache.mjs';
import { verifyRoundAnswer } from '../../cite/src/cite.mjs';
import { createTieredMemory } from '../../memory/src/memory.mjs';
import { FLAGSHIP, PRUNING_CASES, INTERRUPT_CASES } from '../data/dialogue-cases.mjs';

const TOL = 0.2;
const line = (s) => console.log(s);
const pct = (x) => `${(x * 100).toFixed(1)}%`;

let failures = 0;
function gate(name, ok, detail) {
  line(`${ok ? '✅' : '❌'} ${name}${detail ? ` —— ${detail}` : ''}`);
  if (!ok) failures += 1;
}

line('============================================================');
line(' 上下文管理改造验收（裁剪依据 / 摘要字段 / 打断标记 / 重放）');
line('============================================================');

// ---------- 0. 事故复现：旧的按轮截断丢掉第 1 轮过敏史 ----------
const oldTrim = trimByRecency(FLAGSHIP.turns, 10);
line('\n[0] 旧策略 trimByRecency(maxTurns=10)');
line(`    保留轮次: ${oldTrim.keptRounds[0]}..${oldTrim.keptRounds.at(-1)}，被丢轮次: ${oldTrim.droppedRounds.join(',')}`);
gate('旧策略确实丢掉第1轮过敏史', oldTrim.droppedRounds.includes(1) && !oldTrim.keptRounds.includes(1));

// ---------- 1. 验收线 1：裁剪依据误差 ----------
const pr = pruningReport(PRUNING_CASES);
line('\n[1] 裁剪依据（相关性选轮）标注用例');
for (const r of pr.rows) {
  line(`    ${r.name}: pred=[${r.pred}] gold=[${r.gold}] err=${pct(r.errorRate)}${r.fallbackUsed ? ' (零信号退回最近)' : ''}`);
}
line(`    汇总: TP=${pr.tp} FP=${pr.fp} FN=${pr.fn} 误差=${pct(pr.errorRate)}（门槛 ≤ ${pct(TOL)}）`);
gate('裁剪依据误差 ≤ 20%', pr.errorRate <= TOL, `实际 ${pct(pr.errorRate)}`);

// ---------- 2. 验收线 2：摘要字段误差 ----------
const fr = evaluateFields(FIELD_CASES);
line('\n[2] 摘要字段（场景 schema 抽取）标注用例');
for (const r of fr.rows) {
  const miss = r.missing.map((g) => `${g.field}:${g.value}`).join('、');
  const spu = r.spurious.map((p) => `${p.field}:${p.value}`).join('、');
  line(`    ${r.name}: TP=${r.tp} FP=${r.fp} FN=${r.fn} err=${pct(r.errorRate)}${miss ? ` 漏=[${miss}]` : ''}${spu ? ` 多=[${spu}]` : ''}`);
}
line(`    汇总: TP=${fr.tp} FP=${fr.fp} FN=${fr.fn} 误差=${pct(fr.errorRate)} 精确=${pct(fr.precision)} 召回=${pct(fr.recall)}（门槛 ≤ ${pct(TOL)}）`);
gate('摘要字段误差 ≤ 20%', fr.errorRate <= TOL, `实际 ${pct(fr.errorRate)}`);

// ---------- 3. 验收线 3：打断标记误差 ----------
const ir = interruptReport(INTERRUPT_CASES);
line('\n[3] 打断标记（不完整 / 排除语义关联 / 标记送达模型 / 半截话不泄漏）');
for (const r of ir.rows) {
  const ev = r.events.map((e) => `${e.round}轮:${e.ok ? 'ok' : `失败[${e.failed.join(',')}]`}`).join('；');
  line(`    ${r.name}: pred=[${r.predIncomplete}] gold=[${r.gold}] setErr=${pct(r.setError)} 误标=[${r.falseMarks}] ${ev}`);
}
line(`    汇总: 检查项=${ir.totalChecks} 失败=${ir.failures} 误差=${pct(ir.errorRate)}（门槛 ≤ ${pct(TOL)}）`);
gate('打断标记误差 ≤ 20%', ir.errorRate <= TOL, `实际 ${pct(ir.errorRate)}`);

// ---------- 4. 重放确定性 ----------
const cacheA = createSessionCache({ ttlMs: 60000, now: (() => { let t = 1000; return () => t; })() });
const b1 = assembleContext({ ...FLAGSHIP, summaryCache: cacheA });
const b2 = assembleContext({ ...FLAGSHIP, summaryCache: createSessionCache({ ttlMs: 60000, now: () => 1000 }) });
const fp1 = contextFingerprint(b1);
const fp2 = contextFingerprint(b2);
const sameJson = stableStringify(b1) === stableStringify(b2);
line('\n[4] 重放确定性');
line(`    第一次指纹 ${fp1.slice(0, 16)}…`);
line(`    第二次指纹 ${fp2.slice(0, 16)}…`);
line(`    选中轮次: [${b1.selectedRounds}]  摘要命中缓存(第二次无缓存实例)=${b2.summaryFromCache}`);
gate('同一段对话重放两次上下文一致', fp1 === fp2 && sameJson, `fingerprint ${fp1 === fp2 ? '相同' : '不同'}`);

// 同一缓存实例连跑两次：第二次摘要走缓存且内容一致
const b3 = assembleContext({ ...FLAGSHIP, summaryCache: cacheA });
gate('会话摘要缓存复用且内容一致', b3.summaryFromCache === true && b3.summary.text === b1.summary.text);

// ---------- 5. 旗舰端到端：过敏史留住 + 引用可核对 + 打断不泄漏 ----------
line('\n[5] 旗舰 30 轮端到端');
line(`    新管线选中轮次: [${b1.selectedRounds}]（第1轮过敏史 ${b1.selectedRounds.includes(1) ? '保留 ✅' : '丢失 ❌'}）`);
line(`    被丢轮次字段摘要 refs: [${b1.summary?.refs.join(',')}]，摘要 token≈${b1.stats.summaryTokens}`);
line(`    不完整轮: [${b1.incompleteRounds.join(',')}]；混合管线上下文 token≈${b1.stats.contextTokens}`);
gate('第1轮过敏史进入上下文', b1.selectedRounds.includes(1) && b1.contextText.includes('青霉素过敏'));
gate('第17轮打断标记送达模型', b1.notices.some((n) => n.includes('第17轮')) && b1.contextText.includes('【打断标记'));
gate('第17轮半截话未泄漏', !b1.contextText.includes('我需要先跟你核对过敏史和当前用药'));
gate('引用编号表含第1/28轮', b1.citations.some((c) => c.round === 1) && b1.citations.some((c) => c.round === 28));

const goodAnswer = '您有青霉素过敏史[1]，而阿莫西林属于青霉素类，不能自行服用[1][28]，请尽快就医评估。';
const goodVerify = verifyRoundAnswer(goodAnswer, b1.citations, FLAGSHIP.turns);
line(`    模拟回答引用核对: ok=${goodVerify.ok} markers=[${goodVerify.markers}] unsupported=[${goodVerify.unsupported.join(',')}]`);
gate('合法轮次引用可核对通过', goodVerify.ok);
const badMissing = verifyRoundAnswer('可以吃，放心[99]。', b1.citations, FLAGSHIP.turns);
gate('越界引用[99]被检出', !badMissing.ok && badMissing.missing.includes(99));
const badSupport = verifyRoundAnswer('过敏没关系[5]，吃点就行。', b1.citations, FLAGSHIP.turns);
gate('对不上证据的引用[5]被检出', !badSupport.ok && badSupport.unsupported.includes(5));

// 取消落库标记 → 管线识别（模拟用户中途取消第 30 轮前的某轮）
const stored = markTurnInterrupted(
  { round: 30, role: 'assistant', text: '好的，您可以先吃阿莫西林……' },
  { at: 123, partial: '好的，您可以先吃阿莫西林……' },
);
const ib = interruptReport([{ name: '取消即标记', turns: [...FLAGSHIP.turns, stored], query: FLAGSHIP.query, goldIncomplete: [17, 30], leakPhrases: { 30: '您可以先吃阿莫西林' } }]);
gate('取消的半轮被标记且不进上下文', ib.errorRate === 0, `误差 ${pct(ib.errorRate)}`);

// ---------- 6. 跨会话长期记忆 ----------
const mem = createTieredMemory({ now: (() => { let t = 0; return () => (t += 1000); })() });
const w1 = mem.remember(FLAGSHIP.turns[0].text, { sessionId: 'sess-A' });
const w2 = mem.remember('我这次想退款，订单 ORD1，今天就要处理。', { sessionId: 'sess-A' });
line('\n[6] 长期/会话分层记忆');
line(`    过敏史写入层级=${w1.scope}；本次退款诉求层级=${w2.scope}`);
gate('稳定过敏史进长期记忆', w1.scope === 'long');
gate('临时退款诉求留会话层', w2.scope === 'session');
mem.endSession('sess-A');
const recalledNewSession = mem.recall('阿莫西林能吃吗', { sessionId: 'sess-B', topK: 3 });
line(`    新会话(sess-B)召回: [${recalledNewSession.map((r) => `${r.scope}:${r.value ?? r.text.slice(0, 12)}`).join('；')}]`);
gate('新会话仍能召回长期过敏史', recalledNewSession.some((r) => r.scope === 'long' && r.text.includes('青霉素过敏')));
const memBundle = assembleContext({
  turns: FLAGSHIP.turns, query: FLAGSHIP.query, scenario: 'medical', topK: 6,
  longTermFacts: recalledNewSession.filter((r) => r.scope === 'long').map((r) => ({ text: r.text, source: '长期记忆' })),
});
gate('长期记忆注入模型上下文', memBundle.contextText.includes('长期记忆') && memBundle.contextText.includes('青霉素过敏'));

// ---------- 7. 成本 × 完整度 策略对照 ----------
// 两组证据：questionRequired 是回答第30轮用药问题直接依赖的；broadRequired 是整段对话里
// 其他话题的关键事实，用来衡量「摘要压缩保细节」与「相关性裁剪只留当前相关」的取舍。
const questionRequired = [
  { terms: ['青霉素', '过敏'] },
  { terms: ['阿莫西林'] },
  { terms: ['皮疹'] },
];
const broadRequired = FLAGSHIP.choiceRequired;

line('\n[7] 两条路线成本/完整度对照（旗舰 30 轮）');
const cmp = comparePolicies(
  { turns: FLAGSHIP.turns, query: FLAGSHIP.query, scenario: 'medical', topK: 6, keepRecent: 3, required: questionRequired },
  { policies: ['relevance', 'summary', 'max_window'] },
);
for (const e of cmp.evaluations) {
  line(`    ${e.policy.padEnd(11)} tokens=${String(e.tokens).padStart(5)}  当前问题完整度=${pct(e.completeness)} 满足=${e.satisfied}/${e.required} 相似度计算=${e.similarityCalls}`);
  if (e.missing.length) line(`      缺失证据: ${JSON.stringify(e.missing)}`);
}
// 广度完整度：同一批方案对全对话关键事实的覆盖
const broad = Object.fromEntries(
  ['relevance', 'summary', 'max_window'].map((p) => [p, evaluatePolicy(p, { turns: FLAGSHIP.turns, query: FLAGSHIP.query, scenario: 'medical', topK: 6, keepRecent: 3, required: broadRequired })]),
);
for (const [p, r] of Object.entries(broad)) {
  line(`    ${p.padEnd(11)} 全量事实广度=${pct(r.completeness)}（${r.satisfied}/${r.required}）`);
}
const hybridBroad = broadRequired.filter((r) => r.terms.every((t) => b1.contextText.includes(t))).length;
line(`    hybrid(相关性原文+被丢轮字段摘要)  tokens=${String(b1.stats.contextTokens).padStart(5)}  全量事实广度=${pct(hybridBroad / broadRequired.length)}（${hybridBroad}/${broadRequired.length}）—— 生产管线`);

const two = comparePolicies(
  { turns: FLAGSHIP.turns, query: FLAGSHIP.query, scenario: 'medical', topK: 6, keepRecent: 3, required: questionRequired },
  { policies: ['relevance', 'summary'] },
);
line(`    选择规则（当前问题完整度门槛 ${0.8}，达标后取低成本）→ ${two.choice.choice}：${two.choice.reason}`);
line('    取舍结论：相关性裁剪精确但要算相似度、对其他话题事实无覆盖；摘要压缩省 token 且字段化后保住事实/数字/承诺，');
line('    但抽取不到的细节会丢。生产管线取两者之长：相关轮原文 + 被丢轮字段摘要（hybrid）。');
gate('相关性路线对当前用药问题完整度 ≥ 80%', (cmp.evaluations.find((e) => e.policy === 'relevance')?.completeness ?? 0) >= 0.8);
gate('摘要路线全量事实广度 ≥ 80%（字段清单生效）', broad.summary.completeness >= 0.8);
gate('混合管线全量事实广度 ≥ 80%', hybridBroad / broadRequired.length >= 0.8);
gate('对照结果给出确定性选择', typeof two.choice.choice === 'string');

// ---------- 汇总 ----------
line('\n============================================================');
if (failures === 0) {
  line(' 全部验收通过：三条误差线均 ≤ 20%，重放上下文一致。');
} else {
  line(` 有 ${failures} 项验收未通过，请检查。`);
}
line('============================================================');
process.exitCode = failures === 0 ? 0 : 1;
