
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build, numbering, limitDepth, flatten } from '../src/outline.mjs';

const marks = [
  { level: 1, title: 'A' },
  { level: 2, title: 'A1' },
  { level: 2, title: 'A2' },
  { level: 1, title: 'B' },
];
test('顶层两个节点', () => {
  assert.equal(build(marks).length, 2);
});
test('二级挂到一级下', () => {
  assert.equal(build(marks)[0].children.length, 2);
});
test('同级不嵌套', () => {
  assert.equal(build(marks)[1].children.length, 0);
});
test('编号按层级点分', () => {
  assert.equal(numbering(build(marks))[0].children[0].no, '1.1');
});
test('顶层编号连续', () => {
  assert.deepEqual(numbering(build(marks)).map((n) => n.no), ['1', '2']);
});
test('深度限制截断子级', () => {
  const r = limitDepth(numbering(build(marks)), 1);
  assert.equal(r[0].children.length, 0);
});
test('深度限制保留顶层', () => {
  assert.equal(limitDepth(numbering(build(marks)), 1).length, 2);
});
test('扁平化含子级', () => {
  assert.equal(flatten(numbering(build(marks))).length, 4);
});
test('扁平化深度递增', () => {
  assert.equal(flatten(numbering(build(marks)))[1].depth, 1);
});
