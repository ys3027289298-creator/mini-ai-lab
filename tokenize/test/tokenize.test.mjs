
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateTokens, truncateBySentence, truncateFromHead, allocate } from '../src/tokenize.mjs';

test('中文每字约一个 token', () => {
  assert.equal(estimateTokens('你好世界'), 4);
});
test('英文按四分之一算', () => {
  assert.equal(estimateTokens('abcd'), 1);
});
test('空格不算 token', () => {
  assert.equal(estimateTokens('a b'), 1);
});
test('空文本为 0', () => {
  assert.equal(estimateTokens(''), 0);
});

test('未超长不截断', () => {
  assert.equal(truncateBySentence('短句', 100).truncated, false);
});
test('按句边界截断', () => {
  const r = truncateBySentence('第一句。第二句。第三句。', 5);
  assert.equal(r.truncated, true);
  assert.ok(r.text.endsWith('。'));
});
test('截断结果不超预算', () => {
  const r = truncateBySentence('测试句子。'.repeat(20), 6);
  assert.ok(estimateTokens(r.text) <= 6);
});

test('从头截保留尾部', () => {
  const r = truncateFromHead('前面的内容很长很长', 3);
  assert.equal(r.truncated, true);
  assert.ok(r.text.length > 0);
});
test('未超长不截断', () => {
  assert.equal(truncateFromHead('短', 100).truncated, false);
});

test('按权重分配预算', () => {
  const a = allocate(100, [{ name: 'sys', weight: 1 }, { name: 'user', weight: 3 }]);
  assert.equal(a[0].tokens, 25);
  assert.equal(a[1].tokens, 75);
});
test('零预算返回空', () => {
  assert.deepEqual(allocate(0, [{ name: 'a', weight: 1 }]), []);
});
test('零权重返回空', () => {
  assert.deepEqual(allocate(100, [{ name: 'a', weight: 0 }]), []);
});
