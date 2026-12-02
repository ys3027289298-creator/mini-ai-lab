
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { split, normalize, dedupe, leaked, stratify, minStratumSize, stratificationPlan, leakageReport, hardSetSize } from '../src/dataset.mjs';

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

test('每层最小样本量与差距平方成反比', () => {
  const a = minStratumSize(0.12);
  const b = minStratumSize(0.06);
  assert.ok(Math.abs(b / a - 4) < 0.1);
});
test('检测 0.12 的差距每层约需 134', () => {
  assert.ok(Math.abs(minStratumSize(0.12) - 134) <= 1);
});

test('八百条分五层每层一百六', () => {
  const r = stratificationPlan(800, 0.12);
  assert.equal(r.maxStrata, 5);
  assert.equal(r.perStratum, 160);
});
test('五层只能检测十几个点的差距', () => {
  const r = stratificationPlan(800, 0.12);
  assert.ok(r.detectable > 0.09 && r.detectable < 0.13);
});
test('差距要求越小层数越少', () => {
  assert.ok(stratificationPlan(800, 0.05).maxStrata < stratificationPlan(800, 0.12).maxStrata);
});

test('泄漏命中被剔除并记比例', () => {
  const r = leakageReport([{ q: 'A' }, { q: 'b' }, { q: 'c' }, { q: 'd' }], [{ q: 'a ' }]);
  assert.equal(r.kept.length, 3);
  assert.equal(r.dropped.length, 1);
  assert.equal(r.ratio, 0.25);
});
test('剔除比例低可信', () => {
  const ev = Array.from({ length: 100 }, (_, i) => ({ q: 'q' + i }));
  const r = leakageReport(ev, [{ q: 'q0' }]);
  assert.equal(r.trustworthy, true);
});
test('剔除比例高不可信', () => {
  const r = leakageReport([{ q: 'a' }, { q: 'b' }], [{ q: 'A' }, { q: 'B' }]);
  assert.equal(r.trustworthy, false);
});

test('难样本默认占一成', () => {
  assert.equal(hardSetSize(800), 80);
});
test('难样本至少保留一条', () => {
  assert.equal(hardSetSize(3), 1);
});

test('同一份评测集重放两次结果一致', () => {
  const ev = Array.from({ length: 800 }, (_, i) => ({ q: 'q' + i, level: i % 5 }));
  const tr = ev.slice(0, 40);
  const a = { plan: stratificationPlan(800, 0.12), leak: leakageReport(ev, tr) };
  const b = { plan: stratificationPlan(800, 0.12), leak: leakageReport(ev, tr) };
  assert.deepEqual(a, b);
});
