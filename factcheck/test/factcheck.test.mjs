
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claims, numbers, consistent, verdict, summarize } from '../src/factcheck.mjs';

test('按句抽断言', () => {
  assert.equal(claims('a。b。').length, 2);
});
test('抽出数字', () => {
  assert.deepEqual(numbers('增长 12.5%'), [12.5]);
});
test('没有数字返回空', () => {
  assert.deepEqual(numbers('没有数字'), []);
});
test('数字一致', () => {
  assert.equal(consistent('增长 12%', '数据显示增长 12%').ok, true);
});
test('数字缺失被指出', () => {
  assert.deepEqual(consistent('增长 30%', '增长 12%').missing, [30]);
});
test('无来源判不支持', () => {
  assert.equal(verdict('a', []).verdict, 'unsupported');
});
test('全部来源一致判支持', () => {
  assert.equal(verdict('12', ['12', '12']).verdict, 'supported');
});
test('部分一致判部分支持', () => {
  assert.equal(verdict('12', ['12', '13']).verdict, 'partial');
});
test('全不一致判矛盾', () => {
  assert.equal(verdict('12', ['13', '14']).verdict, 'contradicted');
});
test('有矛盾整体失败', () => {
  assert.equal(summarize([{ verdict: 'supported' }, { verdict: 'contradicted' }]), 'fail');
});
test('全部通过才通过', () => {
  assert.equal(summarize([{ verdict: 'supported' }]), 'pass');
});
