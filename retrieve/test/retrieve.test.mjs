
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

test('rrf 同分按稳定 id 定序，与列表传入顺序无关', () => {
  // 两路各自只含一个 id，RRF 分相同（都是 1/(60+1)）
  const a = rrf([['z'], ['a']]);
  const b = rrf([['a'], ['z']]);
  assert.deepEqual(a.map((x) => x.id), ['a', 'z']);
  assert.deepEqual(b.map((x) => x.id), ['a', 'z']);
});
test('rrf 数字 id 按数值序', () => {
  const r = rrf([[100], [2], [1]]);
  assert.deepEqual(r.map((x) => x.id), [1, 2, 100]);
});
test('weighted 同分按 id 定序', () => {
  const lists = [[{ id: 'z', score: 1 }], [{ id: 'a', score: 1 }]];
  // 两路权重相同且各自归一化后都是 1，融合分相同
  const r1 = weighted(lists, [1, 1]);
  const r2 = weighted([...lists].reverse(), [1, 1]);
  assert.deepEqual(r1.map((x) => x.id), ['a', 'z']);
  assert.deepEqual(r2.map((x) => x.id), ['a', 'z']);
});
