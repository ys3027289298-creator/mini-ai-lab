
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { split, normalize, dedupe, leaked, stratify } from '../src/dataset.mjs';

const items = Array.from({ length: 10 }, (_, i) => ({ q: 'q' + i }));

test('按比例划分', () => {
  const r = split(items, { ratio: 0.7 });
  assert.equal(r.train.length, 7);
  assert.equal(r.test.length, 3);
});
test('划分不丢样本', () => {
  const r = split(items);
  assert.equal(r.train.length + r.test.length, 10);
});
test('同种子结果一致', () => {
  const a = split(items, { seed: 7 });
  const b = split(items, { seed: 7 });
  assert.deepEqual(a.train.map((x) => x.q), b.train.map((x) => x.q));
});
test('不同种子结果不同', () => {
  const a = split(items, { seed: 1 });
  const b = split(items, { seed: 99 });
  assert.notDeepEqual(a.train.map((x) => x.q), b.train.map((x) => x.q));
});

test('归一化去空白标点', () => {
  assert.equal(normalize(' Hello, World! '), 'helloworld');
});
test('中文标点也去掉', () => {
  assert.equal(normalize('你好，世界。'), '你好世界');
});

test('重复被去掉', () => {
  const r = dedupe([{ q: 'a' }, { q: 'A ' }, { q: 'b' }]);
  assert.equal(r.kept.length, 2);
  assert.equal(r.dropped.length, 1);
});
test('全不重复全保留', () => {
  assert.equal(dedupe([{ q: 'a' }, { q: 'b' }]).kept.length, 2);
});

test('检测到泄漏', () => {
  const r = leaked([{ q: 'a' }, { q: 'b' }], [{ q: 'A' }, { q: 'c' }]);
  assert.equal(r.length, 1);
});
test('无泄漏返回空', () => {
  assert.deepEqual(leaked([{ q: 'a' }], [{ q: 'b' }]), []);
});

test('按难度分层计数', () => {
  const r = stratify([{ level: 1 }, { level: 1 }, { level: 2 }]);
  assert.deepEqual(r, [{ level: 1, n: 2 }, { level: 2, n: 1 }]);
});
test('分层按等级排序', () => {
  const r = stratify([{ level: 3 }, { level: 1 }]);
  assert.equal(r[0].level, 1);
});
