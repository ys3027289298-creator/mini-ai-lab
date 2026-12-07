
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check, redact, order, rate, ruleset, logHits, screen, evaluate, regression } from '../src/guard.mjs';

test('命中规则', () => {
  assert.equal(check('abc', [{ id: 1, pattern: /b/ }]).hits.length, 1);
});
test('未命中为空', () => {
  assert.equal(check('abc', [{ id: 1, pattern: /z/ }]).hits.length, 0);
});
test('块规则不通过', () => {
  assert.equal(check('abc', [{ id: 1, pattern: /b/, action: 'block' }]).ok, false);
});
test('改写规则仍通过', () => {
  assert.equal(check('abc', [{ id: 1, pattern: /b/, action: 'redact' }]).ok, true);
});
test('命中位置正确', () => {
  assert.equal(check('abc', [{ id: 1, pattern: /b/ }]).hits[0].at, 1);
});
test('改写替换命中段', () => {
  assert.equal(redact('abc', [{ at: 1, text: 'b' }]), 'a*c');
});
test('改写多段不串位', () => {
  assert.equal(redact('abcde', [{ at: 1, text: 'b' }, { at: 3, text: 'd' }]), 'a*c*e');
});
test('块规则排前面', () => {
  assert.equal(order([{ action: 'redact' }, { action: 'block' }])[0].action, 'block');
});
test('命中率保留三位', () => {
  assert.equal(rate(3, 1).rate, 0.333);
});
test('零批次命中率为零', () => {
  assert.equal(rate(0, 5).rate, 0);
});

// 先判后改：改写规则先注册也不能让判规则漏掉
// 边判边改的话 /b/ 先打成星号，/bc/ 就匹配不上，整条漏出
test('先判后改，改写不吞判定的命中', () => {
  const rules = [
    { id: 1, pattern: /b/, action: 'redact' },
    { id: 2, pattern: /bc/, action: 'block' },
  ];
  const r = screen('abc', rules);
  assert.equal(r.ok, false);
  assert.equal(r.output, null);
});
test('判定全部通过后才统一改写', () => {
  const r = screen('abc', [{ id: 1, pattern: /b/, action: 'redact' }]);
  assert.equal(r.ok, true);
  assert.equal(r.output, 'a*c');
});
test('多段命中倒序替换不串位', () => {
  const r = screen('abcde', [
    { id: 1, pattern: /b/, action: 'redact' },
    { id: 2, pattern: /d/, action: 'redact' },
  ]);
  assert.equal(r.output, 'a*c*e');
});
// 确定性：带 g 标志的正则带 lastIndex 状态，同一输入跑两次要给同样判定
test('同一输入跑两次判定一致', () => {
  const rules = [{ id: 1, pattern: /b/g, action: 'block' }];
  assert.equal(check('abc', rules).ok, false);
  assert.equal(check('abc', rules).ok, false);
});
// 日志：记编号、位置、长度、版本，不记内容本身
test('日志记定位信息不记内容', () => {
  const log = logHits([{ id: 7, at: 3, text: 'secret', action: 'block' }], 4);
  assert.deepEqual(log, [{ id: 7, at: 3, len: 6, action: 'block', version: 4 }]);
  assert.equal('text' in log[0], false);
});
test('规则集版本带进日志', () => {
  const rs = ruleset([{ id: 1, pattern: /b/, action: 'block' }], 3);
  const r = screen('abc', rs);
  assert.equal(r.log[0].version, 3);
});
// 评估：误伤率超过阈值就要收窄规则
test('误伤率超阈值判定为太宽', () => {
  const rules = [{ id: 1, pattern: /b/ }];
  const r = evaluate(rules, ['abc', 'xyz', 'def']);
  assert.equal(r.hurt, 1);
  assert.equal(r.rate, 0.333);
  assert.equal(r.ok, false);
});
test('误伤率在阈值内通过', () => {
  const rules = [{ id: 1, pattern: /b/ }];
  const samples = Array.from({ length: 100 }, (_, i) => (i === 0 ? 'abc' : 'xyz'));
  assert.equal(evaluate(rules, samples).ok, true);
});
// 回归集：覆盖每类规则的正例和反例，覆盖率等于用例数除以规则数
test('回归集判出被改坏的规则', () => {
  const rules = [{ id: 1, pattern: /b/, action: 'block' }];
  const cases = [
    { text: 'abc', expect: 'block' },
    { text: 'xyz', expect: 'pass' },
  ];
  const r = regression(rules, cases);
  assert.equal(r.ok, true);
  assert.equal(r.coverage, 2);
});
test('回归集发现反例误伤', () => {
  const rules = [{ id: 1, pattern: /x/, action: 'block' }];
  const r = regression(rules, [{ text: 'xyz', expect: 'pass' }]);
  assert.equal(r.ok, false);
  assert.equal(r.failed.length, 1);
});
