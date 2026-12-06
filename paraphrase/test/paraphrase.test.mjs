
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jaccard, acceptable, keepEntities, lengthOk } from '../src/paraphrase.mjs';

test('完全相同相似度为一', () => {
  assert.equal(jaccard('a b', 'a b'), 1);
});
test('完全无关为零', () => {
  assert.equal(jaccard('a', 'b'), 0);
});
test('部分重合', () => {
  assert.ok(jaccard('a b', 'a c') > 0 && jaccard('a b', 'a c') < 1);
});
test('改太多被拒', () => {
  assert.equal(acceptable('a b c d', 'x y z').reason, 'too_different');
});
test('没改动被拒', () => {
  assert.equal(acceptable('a b', 'a b').reason, 'too_similar');
});
test('适度改写通过', () => {
  assert.equal(acceptable('a b c d e', 'a b c x y').ok, true);
});
test('数字被保留', () => {
  assert.equal(keepEntities('共 3 项', '一共 3 个').ok, true);
});
test('数字丢失被指出', () => {
  assert.deepEqual(keepEntities('共 3 项', '一共几个').missing, ['3']);
});
test('长度膨胀被拒', () => {
  assert.equal(lengthOk('abc', 'a'.repeat(20)).ok, false);
});
test('长度正常通过', () => {
  assert.equal(lengthOk('abc', 'abcd').ok, true);
});
