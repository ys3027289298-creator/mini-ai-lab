
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectLang,
  protect,
  restore,
  inspectMarkers,
  restoreChecked,
  translateWithMarkers,
  buildTranslationPrompt,
  backfillSuccessRate,
  backfillThreshold,
  shouldUseTwoStage,
  assessBackfill,
  compareTranslationStrategies,
  glossaryCheck,
  lengthRatio,
  markerFor,
  markerIds,
  MARKER_OPEN,
  MARKER_CLOSE,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_BACKFILL_THRESHOLD,
} from '../src/translate.mjs';

test('识别中文', () => {
  assert.equal(detectLang('你好世界'), 'zh');
});
test('识别英文', () => {
  assert.equal(detectLang('hello world'), 'en');
});
test('空文本未知', () => {
  assert.equal(detectLang('  '), 'unknown');
});
test('无字母未知', () => {
  assert.equal(detectLang('12345'), 'unknown');
});

// ---------- 结论一：标记形态 ----------

test('保护花括号占位符', () => {
  const { text, slots } = protect('hi {name}');
  assert.equal(slots[0], '{name}');
  assert.ok(!text.includes('{name}'));
});
test('保护 printf 占位符', () => {
  const { slots } = protect('a %s b');
  assert.equal(slots[0], '%s');
});
test('还原回原样', () => {
  const p = protect('hi {name} and ${x}');
  assert.equal(restore(p.text, p.slots), 'hi {name} and ${x}');
});
test('无占位符时不变', () => {
  assert.equal(protect('plain').text, 'plain');
});

test('数字也被保护（题面：一千二百被改写成一千五百）', () => {
  const src = '原价一千二百元，现价一千五百元';
  const p = protect(src);
  assert.deepEqual(p.slots, ['一千二百', '一千五百']);
  // 译文里模型看不到数字本身，无从改写
  assert.ok(!p.text.includes('一千二百'));
  assert.ok(!p.text.includes('一千五百'));
  assert.equal(restore(p.text, p.slots), src);
});

test('阿拉伯数字、货币、百分比、单位都被保护', () => {
  const src = '价格 ¥1,200，成功率 99.9%，温度 5°C，速度 120 km/h，已开通 3 位';
  const p = protect(src);
  assert.deepEqual(p.slots, ['¥1,200', '99.9%', '5°C', '120 km/h', '3']);
  assert.equal(restore(p.text, p.slots), src);
});

test('含「一」的普通词不被误保护', () => {
  const p = protect('统一管理，一些设置，十分方便');
  assert.equal(p.slots.length, 0);
  assert.equal(p.text, '统一管理，一些设置，十分方便');
});

test('两位及以上的中文数字被保护', () => {
  const p = protect('共十一人，完成百分之九十');
  assert.deepEqual(p.slots, ['十一', '百分之九十']);
});

test('标记形态为私有区字符且带编号', () => {
  assert.ok(MARKER_OPEN.codePointAt(0) >= 0xe000 && MARKER_OPEN.codePointAt(0) <= 0xf8ff);
  assert.ok(MARKER_CLOSE.codePointAt(0) >= 0xe000 && MARKER_CLOSE.codePointAt(0) <= 0xf8ff);
  assert.equal(markerFor(7), `${MARKER_OPEN}7${MARKER_CLOSE}`);
  assert.deepEqual(markerIds(`${MARKER_OPEN}0${MARKER_CLOSE}x${MARKER_OPEN}1${MARKER_CLOSE}`), [0, 1]);
});

test('可关闭数字保护，只保护变量', () => {
  const p = protect('hi {name}, 120 元', { protectNumbers: false });
  assert.deepEqual(p.slots, ['{name}']);
  assert.equal(restore(p.text, p.slots), 'hi {name}, 120 元');
});

// ---------- 结论三：语序处理 ----------

test('译文换了语序，按编号还原不串位', () => {
  const p = protect('价格 1200，库存 35');
  // 目标语言换了语序：库存在前、价格在后，两个标记整体搬家（标记本身完好）
  const translated = `Stock ${markerFor(1)}, price ${markerFor(0)}`;
  assert.equal(restore(translated, p.slots), 'Stock 35, price 1200');
});

test('两个编号互换位置后还原仍然正确', () => {
  const p = protect('A: {x}, B: {y}');
  // 模拟模型交换两个标记的位置
  const m0 = markerFor(0), m1 = markerFor(1);
  const translated = `B: ${m0}, A: ${m1}`;
  assert.equal(restore(translated, p.slots), 'B: {x}, A: {y}');
  // 若按出现顺序匹配（错误做法）会得到 'B: {x}, A: {y}'？位置法会取 slots[0] 给第一个
  // 标记——这里恰好也相同；下面用值不同的例子证伪位置法。
});

test('位置还原法会串位，编号还原法不会（证伪对照）', () => {
  // 原文按出现顺序：编号0=10（苹果），编号1=20（香蕉）
  const slots = ['10', '20'];
  // 译文换了语序，先出现编号1（香蕉），再出现编号0（苹果）
  const translated = `${MARKER_OPEN}1${MARKER_CLOSE} bananas, ${MARKER_OPEN}0${MARKER_CLOSE} apples`;
  // 正确：按编号取
  assert.equal(restore(translated, slots), '20 bananas, 10 apples');
  // 错误的位置法：按出现顺序依次取 slots[0], slots[1]
  const positional = translated
    .replace(new RegExp(`${MARKER_OPEN}\\d+${MARKER_CLOSE}`, 'g'), (() => {
      let i = 0;
      return () => slots[i++];
    })());
  assert.equal(positional, '10 bananas, 20 apples'); // 串了
});

// ---------- 结论二：还原的校验 ----------

test('标记齐全时校验通过', () => {
  const p = protect('价格 1200，库存 35');
  const check = inspectMarkers(p.text, p.slots);
  assert.equal(check.ok, true);
  assert.equal(check.count, 2);
});

test('标记被模型删掉：校验报缺失，且不静默丢弃', () => {
  const p = protect('价格 1200，库存 35');
  // 模型删掉了第二个标记
  const dropped = p.text.replace(markerFor(1), '');
  const check = inspectMarkers(dropped, p.slots);
  assert.equal(check.ok, false);
  assert.deepEqual(check.missing, [1]);
  assert.equal(check.reason, 'count_mismatch');
  // 校验+还原：失败要被报出，其余标记照常还原，不把整段结果悄悄放行
  const r = restoreChecked(dropped, p.slots);
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, [1]);
  assert.equal(r.text, '价格 1200，库存 ');
});

test('标记重复出现：校验报 duplicated', () => {
  const p = protect('a 10 b 20');
  const dup = p.text + markerFor(0);
  const check = inspectMarkers(dup, p.slots);
  assert.equal(check.ok, false);
  assert.deepEqual(check.duplicated, [0]);
  assert.equal(check.reason, 'count_mismatch');
});

test('只有编号错、数量对：校验报 missing/unexpected', () => {
  const p = protect('a 10 b 20');
  const wrong = p.text.replace(markerFor(1), markerFor(5));
  const check = inspectMarkers(wrong, p.slots);
  assert.equal(check.ok, false);
  assert.deepEqual(check.missing, [1]);
  assert.deepEqual(check.unexpected, [5]);
  // 数量对、开闭字符对，所以不是 count_mismatch，而是编号层面的错误
  assert.equal(check.reason, 'missing');
});

test('开闭字符不成对：校验报失败', () => {
  const p = protect('a 10 b 20');
  const broken = p.text.replace(MARKER_CLOSE, '');
  const check = inspectMarkers(broken, p.slots);
  assert.equal(check.ok, false);
  assert.equal(check.openCount, 2);
  assert.equal(check.closeCount, 1);
});

test('无标记时校验通过', () => {
  const check = inspectMarkers('plain', []);
  assert.equal(check.ok, true);
  assert.equal(check.expected, 0);
});

// ---------- 提示要求保留标记 ----------

test('提示里明确要求保留标记', () => {
  const prompt = buildTranslationPrompt(`hi ${markerFor(0)}`, { target: 'en', total: 1 });
  assert.ok(prompt.includes('原样保留'));
  assert.ok(prompt.includes('不能变'));
  assert.ok(prompt.includes(markerFor(0)));
});

// ---------- 重译循环 ----------

test('首次漏标记，第二次补齐成功', async () => {
  const p = protect('价格 1200，库存 35');
  let calls = 0;
  const result = await translateWithMarkers('价格 1200，库存 35', async (text) => {
    calls += 1;
    if (calls === 1) return text.replace(markerFor(1), ''); // 第一次丢掉一个
    return `Price ${markerFor(0)}, stock ${markerFor(1)}`;
  });
  assert.equal(result.ok, true);
  assert.equal(result.attempts, 2);
  assert.equal(result.text, 'Price 1200, stock 35');
  assert.equal(calls, 2);
  assert.equal(result.errors[0].reason, 'count_mismatch');
});

test('始终漏标记：用尽次数后返回失败，不交出半成品', async () => {
  const result = await translateWithMarkers('价格 1200，库存 35', async (text) => {
    return text.replace(markerFor(1), '');
  });
  assert.equal(result.ok, false);
  assert.equal(result.text, null);
  assert.equal(result.attempts, DEFAULT_MAX_ATTEMPTS);
  assert.equal(result.errors.length, DEFAULT_MAX_ATTEMPTS);
});

test('翻译函数抛错也重试', async () => {
  let calls = 0;
  const result = await translateWithMarkers('a 10', async (text) => {
    calls += 1;
    if (calls === 1) throw new Error('network');
    return text;
  });
  assert.equal(result.ok, true);
  assert.equal(result.attempts, 2);
  assert.equal(result.errors[0].reason, 'translator_error');
});

test('空结果不当作成功', async () => {
  const result = await translateWithMarkers('a 10', async () => null);
  assert.equal(result.ok, false);
  assert.equal(result.text, null);
});

test('同一段文案重放两次得到同样的还原结果（确定性）', async () => {
  const src = '价格 ¥1,200（一千二百元），已有 3 位用户，成功率 99.9%';
  const run = () => translateWithMarkers(src, async (text) => {
    // 固定行为的伪翻译：调换两个标记位置 + 改写文字
    const parts = text.split(new RegExp(`${MARKER_OPEN}(\\d+)${MARKER_CLOSE}`, 'g'));
    return `translated ${parts.slice(1).join(' ')}`.trim();
  });
  const a = await run();
  const b = await run();
  assert.deepEqual(a, b);
});

// ---------- 两阶段回填 ----------

test('回填成功率 = 成功回填的标记数 / 总标记数', () => {
  assert.equal(backfillSuccessRate(9, 10), 0.9);
  assert.equal(backfillSuccessRate(10, 10), 1);
  assert.equal(backfillSuccessRate(0, 10), 0);
  assert.equal(backfillSuccessRate(0, 0), 1); // 无标记无需回填
  assert.equal(backfillSuccessRate({ backfilled: 8, total: 10 }), 0.8);
  // 夹到 [0, total]
  assert.equal(backfillSuccessRate(12, 10), 1);
  assert.equal(backfillSuccessRate(-1, 10), 0);
});

test('阈值由回填错误代价定出', () => {
  // 额外一次调用代价 1，回填错一个标记代价 10 → 阈值 0.9
  assert.equal(backfillThreshold({ extraCallCost: 1, backfillErrorCost: 10 }), 0.9);
  assert.equal(DEFAULT_BACKFILL_THRESHOLD, 0.9);
  // 回填错误越贵，要求回填越可靠才允许用两阶段：阈值 = 1 - 调用代价/错误代价
  // 错误代价 20 → 0.95（近乎要求全回填）；错误代价 2 → 0.5（回填一半就够）
  const expensive = backfillThreshold({ extraCallCost: 1, backfillErrorCost: 20 });
  const cheap = backfillThreshold({ extraCallCost: 1, backfillErrorCost: 2 });
  assert.equal(expensive, 0.95);
  assert.equal(cheap, 0.5);
  assert.ok(expensive > cheap);
  // 非法代价安全兜底
  assert.equal(backfillThreshold({ extraCallCost: 1, backfillErrorCost: 0 }), 0);
});

test('低于阈值退回单阶段', () => {
  assert.equal(shouldUseTwoStage(0.95).useTwoStage, true);
  const low = shouldUseTwoStage(0.7);
  assert.equal(low.useTwoStage, false);
  assert.equal(low.reason, 'fallback_single_stage');
});

test('从回填后文本直接评估成功率', () => {
  const slots = ['1200', '35', '99.9%'];
  const text = `p ${markerFor(0)} s ${markerFor(1)} u ${markerFor(2)}`;
  const r = assessBackfill(text, slots);
  assert.equal(r.successRate, 1);
  assert.equal(r.useTwoStage, true);
  const lost = text.replace(markerFor(2), '');
  const r2 = assessBackfill(lost, slots);
  assert.ok(Math.abs(r2.successRate - 2 / 3) < 1e-9);
  assert.equal(r2.useTwoStage, false); // 2/3 < 0.9
});

// ---------- 两种做法对照 ----------

test('标记保护 vs 变量抽出：按成本与质量排序', () => {
  const r = compareTranslationStrategies([
    { name: 'markerProtection', calls: 1, quality: 0.8 },
    { name: 'extractVariables', calls: 2, quality: 0.9 },
  ]);
  // 质量优先：变量抽出质量更高排第一，但代价是多一次调用
  assert.equal(r.selected.name, 'extractVariables');
  assert.equal(r.ranking.length, 2);
  // 成本优先：标记保护排第一
  const byCost = compareTranslationStrategies([
    { name: 'markerProtection', calls: 1, quality: 0.8 },
    { name: 'extractVariables', calls: 2, quality: 0.9 },
  ], { prefer: 'cost' });
  assert.equal(byCost.selected.name, 'markerProtection');
});

test('同质量时调用次数少的排前，完全并列时按名字稳定', () => {
  const r = compareTranslationStrategies([
    { name: 'b', calls: 1, quality: 0.8 },
    { name: 'a', calls: 1, quality: 0.8 },
  ]);
  assert.deepEqual(r.ranking.map((x) => x.name), ['a', 'b']);
});

// ---------- 既有能力 ----------

test('术语译法错误被发现', () => {
  const bad = glossaryCheck([['cache hit', '命中缓存'], ['cache hit', '缓存命中']], [{ from: 'cache hit', to: '缓存命中' }]);
  assert.equal(bad.length, 1);
});
test('术语一致无问题', () => {
  const bad = glossaryCheck([['cache hit', '缓存命中'], ['cache hit', '缓存命中']], [{ from: 'cache hit', to: '缓存命中' }]);
  assert.equal(bad.length, 0);
});
test('长度比例', () => {
  assert.equal(lengthRatio('abcd', 'abcdefgh').ratio, 2);
});
test('超预算被发现', () => {
  assert.equal(lengthRatio('ab', 'abcdefgh').overBudget, true);
});
test('空原文安全', () => {
  assert.equal(lengthRatio('', 'x').overBudget, false);
});
