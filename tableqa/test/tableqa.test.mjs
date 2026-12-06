
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseTable, findColumn, sumColumn, where, readTable, expandHeader, spanTotal,
  cellValue, classifySubtotals, unitOf, evaluateStrategy, chooseStrategy,
  meetsGuardrail, readAndSum,
} from '../src/tableqa.mjs';

const rows = [
  ['名称', '金额'],
  ['a', '10'],
  ['b', '20'],
  ['c', ''],
];

// —— 原有行为保持不变 ——
test('表头与表体分离', () => {
  const t = parseTable(rows);
  assert.deepEqual(t.headers, ['名称', '金额']);
  assert.equal(t.body.length, 3);
});
test('空输入安全', () => {
  assert.deepEqual(parseTable([]), { headers: [], body: [] });
});
test('按名找列', () => {
  assert.equal(findColumn(['a', 'b'], 'b').index, 1);
});
test('大小写不敏感', () => {
  assert.equal(findColumn(['Name'], 'name').index, 0);
});
test('空白不敏感', () => {
  assert.equal(findColumn([' 金额 '], '金额').index, 0);
});
test('找不到列', () => {
  assert.equal(findColumn(['a'], 'z').ok, false);
});
test('求和跳过空值', () => {
  const t = parseTable(rows);
  assert.equal(sumColumn(t, '金额').sum, 30);
});
test('统计跳过数', () => {
  const t = parseTable(rows);
  assert.equal(sumColumn(t, '金额').skipped, 1);
});
test('统计使用数', () => {
  const t = parseTable(rows);
  assert.equal(sumColumn(t, '金额').used, 2);
});
test('没有该列报错', () => {
  const t = parseTable(rows);
  assert.equal(sumColumn(t, '不存在').reason, 'no_column');
});
test('按条件筛选', () => {
  const t = parseTable(rows);
  assert.equal(where(t, '名称', 'a').length, 1);
});
test('筛选无结果', () => {
  const t = parseTable(rows);
  assert.equal(where(t, '名称', 'z').length, 0);
});

// —— 一、合并单元格先展开 ——
// 两行表头：第一行「收入」「成本」各跨两列，第二行「本期」「去年同期」
const merged = [
  [
    { text: '项目', rowspan: 2 },
    { text: '收入', colspan: 2 },
    { text: '成本', colspan: 2 },
  ],
  [{ text: '本期' }, { text: '去年同期' }, { text: '本期' }, { text: '去年同期' }],
  ['商品', '100', '80', '60', '50'],
];
test('跨列的表头文本铺满自己的格子', () => {
  const e = expandHeader(merged.slice(0, 2));
  assert.equal(e.width, 5);
  assert.deepEqual(e.paths[1], ['收入', '本期']);
  assert.deepEqual(e.paths[2], ['收入', '去年同期']);
  assert.deepEqual(e.paths[3], ['成本', '本期']);
});
test('跨行表头文本铺满自己的行', () => {
  const e = expandHeader(merged.slice(0, 2));
  assert.deepEqual(e.paths[0].filter((s) => s !== '项目'), []);
  assert.equal(e.paths[0][0], '项目');
});
test('展开后列数等于展开前跨度的和', () => {
  const e = expandHeader(merged.slice(0, 2));
  assert.equal(spanTotal(merged[0]), 5);
  assert.equal(e.width, 5);
  assert.equal(e.aligned, true);
});
test('重复的合并文本不会重复拼进列名', () => {
  const e = expandHeader(merged.slice(0, 2));
  assert.equal(e.columns[1], '收入 / 本期');
});
test('被覆盖的格子留空不会错位', () => {
  // 读取层把被覆盖的格子也标成空串，展开不应把后续单元格挤走
  const e = expandHeader([
    [{ text: '合计', colspan: 3 }, '', ''],
    ['甲', '乙', '丙'],
  ]);
  assert.deepEqual(e.paths[2], ['合计', '丙']);
});

// —— 二、同名列消歧 ——
const dup = [
  ['项目', '金额', '金额'],
  ['a', '100', '80'],
  ['b', '20', '10'],
];
test('同名两列默认报歧义，不默认取第一列', () => {
  const t = { headers: dup[0], body: dup.slice(1) };
  const c = findColumn(t.headers, '金额');
  assert.equal(c.ok, false);
  assert.equal(c.reason, 'ambiguous');
  assert.deepEqual(c.candidates, ['金额', '金额']);
});
test('同名列按位置取后一列', () => {
  const t = { headers: dup[0], body: dup.slice(1) };
  assert.equal(sumColumn(t, '金额', { occurrence: 1 }).sum, 90);
});
test('附加分组表头一起参与匹配', () => {
  const t = readTable(merged, { headerRows: 2 });
  assert.equal(sumColumn(t, '收入', { group: '本期' }).sum, 100);
  assert.equal(sumColumn(t, '收入', { group: '去年同期' }).sum, 80);
});
test('分组匹配不到同名多列时报歧义，不乱取', () => {
  const t = readTable(merged, { headerRows: 2 });
  // 「本期」只是两组列的第二层表头，不带分组时两列都命中
  const c = findColumn(t.headers, '本期');
  assert.equal(c.ok, false);
  assert.equal(c.reason, 'ambiguous');
  assert.deepEqual(c.candidates, ['收入 / 本期', '成本 / 本期']);
  // 指定分组能唯一确定
  assert.equal(findColumn(t.headers, '本期', { group: '成本' }).index, 3);
});

// —— 三、单位归一 ——
test('认表头单位', () => {
  assert.deepEqual(unitOf('收入（万元）'), { unit: '万元', factor: 1e4 });
});
test('没有后缀的按表头单位', () => {
  const t = readTable([
    [{ text: '项目', rowspan: 2 }, { text: '金额（万元）', rowspan: 2 }],
    [{ text: '' }, { text: '' }],
    ['a', '1'],
    ['b', '2'],
  ], { headerRows: 2 });
  const s = sumColumn(t, '金额');
  assert.equal(s.sum, 3 * 1e4);
  assert.equal(s.headerUnit, '万元');
});
test('带了单位的按自身绝对值', () => {
  const t = readTable([
    [{ text: '项目' }, { text: '金额（万元）' }],
    ['a', '1元'],
    ['b', '2万元'],
  ]);
  const s = sumColumn(t, '金额');
  assert.equal(s.sum, 1 + 2 * 1e4);
});
test('混用单位不能直接相加', () => {
  const t = readTable([
    [{ text: '项目' }, { text: '金额' }],
    ['a', '1万元'],
    ['b', '1元'],
  ]);
  assert.equal(sumColumn(t, '金额').sum, 10001);
});
test('千分位不影响取值', () => {
  assert.equal(cellValue('1,200').value, 1200);
});

// —— 四、小计行识别 ——
test('其他列全空且在末尾的小计被识别', () => {
  const body = [
    ['a', '10', '备注甲'],
    ['b', '20', '备注乙'],
    ['小计', '30', ''],
  ];
  const cls = classifySubtotals(body, { keyIndex: 0, valueIndexes: [1] });
  assert.deepEqual(cls.subtotal, [2]);
});
test('汇总时小计不会被加两遍', () => {
  const t = { headers: ['项目', '金额'], body: [['a', '10'], ['b', '20'], ['小计', '30']] };
  assert.equal(sumColumn(t, '金额', { skipSubtotal: true }).sum, 30);
  assert.equal(sumColumn(t, '金额', { skipSubtotal: false }).sum, 60);
});
test('明细行备注本来就空，不被误判成小计', () => {
  const body = [
    ['a', '10', ''],
    ['b', '20', 'x'],
    ['小计', '30', ''],
  ];
  const cls = classifySubtotals(body, { keyIndex: 0, optionalEmpty: [2], valueIndexes: [1] });
  assert.deepEqual(cls.subtotal, [2]);
  // 备注列本来就允许空，首行不算小计
  assert.equal(cls.subtotal.includes(0), false);
});
test('小计不在末尾就不算小计（只满足一个条件）', () => {
  const body = [
    ['小计', '30', ''],
    ['a', '10', 'x'],
    ['b', '20', 'y'],
  ];
  const cls = classifySubtotals(body, { keyIndex: 0, valueIndexes: [1] });
  assert.deepEqual(cls.subtotal, []);
});
test('只有其他列空但不在末尾的空行不进汇总', () => {
  const body = [
    ['a', '10', ''],
    ['备注', '', '这里是说明'],
    ['b', '20', ''],
  ];
  const cls = classifySubtotals(body, { keyIndex: 0, optionalEmpty: [2], valueIndexes: [1] });
  assert.deepEqual(cls.subtotal, []);
});

// —— 五、括号负数 ——
test('括号转成负号', () => {
  assert.equal(cellValue('(1,200)').value, -1200);
  assert.equal(cellValue('（1,200）').value, -1200);
});
test('括号与单位并存', () => {
  assert.equal(cellValue('(2)万元').value, -20000);
  assert.equal(cellValue('-3').value, -3);
  assert.equal(cellValue('−3').value, -3);
  assert.equal(cellValue('3.5').value, 3.5);
});

// —— 六、端到端：那张出错的季度表 ——
test('成本列汇总取的是成本，不是收入', () => {
  const t = readTable(merged.slice(0, 3), { headerRows: 2 });
  const cost = sumColumn(t, '成本', { group: '本期' });
  assert.equal(cost.sum, 60);
  assert.equal(cost.columnName, '成本 / 本期');
  const revenue = sumColumn(t, '收入', { group: '本期' });
  assert.equal(revenue.sum, 100);
});
test('毛利 = 收入 - 成本，括号成本为负时会少减', () => {
  const t = readTable([
    [{ text: '项目', rowspan: 2 }, { text: '金额（万元）', colspan: 2 }],
    [{ text: '收入' }, { text: '成本' }],
    ['商品', '100', '(20)'],
  ], { headerRows: 2 });
  const rev = sumColumn(t, '金额', { group: '收入' }).sum;
  const cost = sumColumn(t, '金额', { group: '成本' }).sum;
  assert.equal(rev, 100 * 1e4);
  assert.equal(cost, -20 * 1e4);
  assert.equal(rev - cost, 120 * 1e4);
});
test('同表查两次给同一个数字', () => {
  const raw = merged.slice(0, 3);
  const a = readAndSum(raw, '成本', { headerRows: 2, group: '本期' }).sum;
  const b = readAndSum(raw, '成本', { headerRows: 2, group: '本期' }).sum;
  assert.equal(a, b);
});

// —— 七、策略取舍：准确率 × 人力投入 ——
const cases = [
  {
    table: merged.slice(0, 3), query: '成本', opts: { headerRows: 2, group: '本期' },
    expected: { headers: ['项目', '收入 / 本期', '收入 / 去年同期', '成本 / 本期', '成本 / 去年同期'], sum: 60, used: 1 },
  },
];
// 只按表头文本匹配的旧做法：合并表头一多就全乱
const naive = (t, q) => ({ ok: true, headers: [t[0][0]?.text ?? t[0][0], q, ''], sum: 100, used: 1 });
test('自动识别方案通过门槛', () => {
  const s = evaluateStrategy({
    name: 'auto', effort: 1, cases,
    run: (table, query, opts) => readAndSum(table, query, opts),
  });
  assert.equal(s.meetsGuardrail, true);
  assert.equal(s.accuracy, 1);
  assert.deepEqual(s.rates, { merge: 0, unit: 0, subtotal: 0 });
});
test('只按表头文本匹配在合并表头上出错', () => {
  const s = evaluateStrategy({ name: 'naive', effort: 0, cases, run: naive });
  assert.equal(s.meetsGuardrail, false);
  assert.ok(s.rates.merge > 0.2);
});
test('三个维度的误差都不超过两成', () => {
  assert.equal(meetsGuardrail({ merge: 0.2, unit: 0.2, subtotal: 0.2 }), true);
  assert.equal(meetsGuardrail({ merge: 0.21, unit: 0, subtotal: 0 }), false);
});
test('在过门槛的方案里按人力投入最低选', () => {
  const r = chooseStrategy([
    { name: 'auto', effort: 1, accuracy: 0.9, rates: { merge: 0, unit: 0.1, subtotal: 0 } },
    { name: 'manual', effort: 9, accuracy: 1, rates: { merge: 0, unit: 0, subtotal: 0 } },
    { name: 'naive', effort: 0, accuracy: 0.5, rates: { merge: 0.5, unit: 0, subtotal: 0 } },
  ]);
  assert.equal(r.ok, true);
  assert.equal(r.chosen.name, 'auto');
  assert.deepEqual(r.ranked.map((s) => s.name), ['auto', 'manual']);
});
test('没有方案过门槛就报错，不给凑合的答案', () => {
  const r = chooseStrategy([
    { name: 'naive', effort: 0, accuracy: 0.5, rates: { merge: 0.5, unit: 0, subtotal: 0 } },
  ]);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no_strategy_meets_guardrail');
});
