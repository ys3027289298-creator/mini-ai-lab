
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTable, findColumn, sumColumn, where } from '../src/tableqa.mjs';

const rows = [
  ['名称', '金额'],
  ['a', '10'],
  ['b', '20'],
  ['c', ''],
];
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
