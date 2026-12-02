#!/usr/bin/env node
// 语义缓存标定与回放评测入口（可复现实验脚本）：
//   node cache/bench/cache-calibrate.mjs
// 产出：artifacts/cache-evaluation.json（完整指标与逐事件判定），并在终端打印结论表。
// 该脚本只依赖仓库内的 cache/data 与 cache/src，不访问网络、不读 artifacts。
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as data from '../data/cache-cases.mjs';
import { runAllExperiments } from '../src/evaluation.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..', '..');
const OUT_DIR = join(REPO_ROOT, 'artifacts');
const OUT_FILE = join(OUT_DIR, 'cache-evaluation.json');

const result = runAllExperiments(data);

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(OUT_FILE, `${JSON.stringify(result, null, 2)}\n`, 'utf8');

const line = (k, v) => console.log(`${k.padEnd(34)} ${v}`);
console.log('================ 语义缓存标定/回放评测 ================');
line('数据集', `${result.dataset.groups} 等价组 / ${result.dataset.trapPairs} 陷阱对 / ${result.dataset.sessions} 会话 / ${result.dataset.replayEvents} 回放事件 / ${result.dataset.calibrationPairs} 标定对`);
console.log('\n[1] 阈值反解（FPR 随阈值单调；α=误命中可接受率）');
line('均衡容忍度 α', result.calibration.defaultTolerance);
line('均衡阈值 τ_balanced (α=1%)', result.calibration.balancedThreshold);
line('推荐容忍度 α*', result.calibration.recommendedTolerance);
line('推荐阈值 τ* (生产默认)', result.calibration.recommendedThreshold);
line('α=1% 该阈值实测 FPR / TPR', `${result.calibration.defaultFpr} / ${result.calibration.defaultTpr}`);
for (const t of result.calibration.tiers) {
  line(`  α=${t.tolerance}`, `τ=${t.threshold}  (FPR=${t.fpr}, TPR=${t.tpr})`);
}
line('旧低阈值 0.80 的 FPR/TPR', `${result.calibration.legacyLowThreshold.fpr} / ${result.calibration.legacyLowThreshold.tpr}`);
console.log('  最难负例（决定边界的高相似陷阱）:');
for (const h of result.calibration.hardestNegatives.slice(0, 4)) {
  console.log(`    ${h.score}  ${h.a}  ≠  ${h.b}  [${h.scene}]`);
}
console.log('\n[2] 按错答代价分泳道的阈值');
for (const t of result.costTiers) line(`${t.lane} (cost=${t.cost}, α=${t.alpha})`, `τ≈${t.threshold}`);

console.log('\n[3] 两种缓存粒度对照（同一批 held-out 口语改写）');
const s = result.granularity.sentence;
const e = result.granularity.entityIntent;
console.log('  整句缓存      : 正确命中率', s.hitRate, '(实体子集', s.entityBearing.hitRate, '/ 知识子集', s.knowledge.hitRate + ')', ' 误命中率', s.falseHitRate, ' 复杂度分', s.complexityScore, ' 模式专属代码行', s.modeCodeLoc);
console.log('  实体+意图缓存 : 正确命中率', e.hitRate, '(实体子集', e.entityBearing.hitRate, '/ 知识子集', e.knowledge.hitRate + ')', ' 误命中率', e.falseHitRate, ' 抽取覆盖', e.extractionCoverage, ' 复杂度分', e.complexityScore, ' 模式专属代码行', e.modeCodeLoc);
const rk = result.granularity.ranking;
line('按命中率排序（全量/实体子集）', `${rk.byHitRate} / ${rk.byHitRateEntityBearing}`);
line('按实现复杂度排序', rk.byComplexity);
line('效用 U(sentence)/U(EI)', `${rk.utilitySentence} / ${rk.utilityEntityIntent}（λ=${rk.lambdaPrimary}，交叉 λ*=${rk.crossoverLambda}）`);
line('选定主粒度', rk.selectedPrimaryGranularity);
console.log('  裁决依据:', rk.rationale);

console.log('\n[4] 多轮上下文消融（跟进轮）');
const mt = result.multiTurn;
line('跟进轮数', mt.followUpCount);
line('单轮裸匹配正确命中率 h1', mt.hSingleStandaloneCorrect);
line('上下文可复用比例 R', mt.contextReuseRatio);
line('近似式预测 h1×R', mt.formulaPredictedMultiHit);
line('当前句匹配实测正确命中', mt.hCurrentOnlyAnyHit === mt.hSingleStandaloneCorrect ? mt.hSingleStandaloneCorrect : `${mt.hSingleStandaloneCorrect}(正确)/任意命中${mt.hCurrentOnlyAnyHit}`);
line('上下文入键实测正确命中', mt.hContextKeyedCorrect);
line('当前句策略错答数 / 上下文策略错答数', `${mt.currentOnlyWrong} / ${mt.contextKeyedWrong}`);
console.log('  指代碰撞对（两句完全相同的「那它有货吗」）:');
for (const c of mt.collisionCheck.currentOnlyDecisions) console.log(`    current-only ${c.session}: 命中 ${c.matched} correct=${c.correct} score=${c.score}`);
for (const c of mt.collisionCheck.contextFps) console.log(`    context-keyed ${c.session}: fp=${c.ctxFp} 实体=${(c.resolved || []).join('+')} 命中 ${c.matched} correct=${c.correct}`);

console.log('\n[5] 整批重放（两次）与策略对比');
for (const name of ['naive', 'hardened']) {
  const r = result.replay[name];
  line(name, `判定分布=${JSON.stringify(Object.fromEntries(Object.entries(r).filter(([k]) => typeof r[k] === 'number' && !['total', 'cacheHits', 'wrong', 'correctResolved'].includes(k))))}`);
  line(`${name} 缓存命中/错答/正确处理`, `${r.cacheHits} / wrong=${r.wrong} / correctResolved=${r.correctResolved}`);
  line(`${name} 两次重放一致`, `${r.determinism.equal} (hash ${r.determinism.hash1} == ${r.determinism.hash2})`);
  if (r.wrongCases?.length) {
    for (const w of r.wrongCases.slice(0, 8)) console.log(`    WRONG ${w.id} "${w.text}" user=${w.user} expected=${w.expected} matched=${w.matched}`);
  }
}
line('分类器标签一致率', result.classification.accuracy);
line('总体重放确定性', result.conclusions.replayDeterministic);
console.log('  旧文本缓存阈值敏感性（同一批 62 事件）:');
for (const sw of result.replay.naiveSweep) {
  console.log(`    τ=${sw.threshold}  正确命中=${sw.hitCorrect}  错答=${sw.hitWrong}  未命中=${sw.miss}`);
}
console.log(`\n证据已写入: ${OUT_FILE}`);

// 硬不变量：确定性必须成立；推荐管线不得有错答
const failures = [];
if (!result.replay.naive.determinism.equal || !result.replay.hardened.determinism.equal) failures.push('重放两次判定不一致');
if (result.replay.hardened.wrong !== 0) failures.push(`推荐管线存在 ${result.replay.hardened.wrong} 个错答`);
if (!result.conclusions.replayDeterministic) failures.push('确定性结论为 false');
if (failures.length) {
  console.error('\n[FAIL]', failures.join('；'));
  process.exit(1);
}
console.log('\n[OK] 确定性与推荐管线零错答不变量全部满足。');
