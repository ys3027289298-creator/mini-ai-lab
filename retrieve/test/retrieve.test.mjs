
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rrf, weighted, dedupe, withFallback } from '../src/retrieve.mjs';

test('rrf 高位更优', () => {
  const r = rrf([['a', 'b'], ['a']]);
  assert.equal(r[0].id, 'a');
});
test('rrf 多路都出现的加分', () => {
  const r = rrf([['a'], ['a'], ['b']]);
  assert.ok(r[0].score > r[1].score);
});
test('rrf 空输入返回空', () => {
  assert.deepEqual(rrf([]), []);
});
test('加权融合按权重', () => {
  const r = weighted(
    [[{ id: 'a', score: 1 }], [{ id: 'b', score: 1 }]],
    [0.9, 0.1]
  );
  assert.equal(r[0].id, 'a');
});
test('缺少分数不崩', () => {
  const r = weighted([[{ id: 'a' }]], [1]);
  assert.equal(r[0].id, 'a');
});
test('去重保留首次', () => {
  const r = dedupe([{ id: 1, s: 'x' }, { id: 1, s: 'y' }]);
  assert.equal(r.length, 1);
  assert.equal(r[0].s, 'x');
});
test('自定义 key 去重', () => {
  const r = dedupe([{ u: 'a' }, { u: 'a' }], (x) => x.u);
  assert.equal(r.length, 1);
});
test('有结果不用兜底', () => {
  assert.deepEqual(withFallback([{ id: 1 }], [{ id: 0 }]), [{ id: 1 }]);
});
test('无结果用兜底', () => {
  assert.deepEqual(withFallback([], [{ id: 0 }]), [{ id: 0 }]);
});
test('null 也走兜底', () => {
  assert.deepEqual(withFallback(null, 'fb'), 'fb');
});
