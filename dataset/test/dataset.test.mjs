
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  split, normalize, dedupe, leaked, stratify,
  createRng, textSimilarity, ngramJaccard, dice, charNgrams, editSimilarity,
  leakageDetection, detectContextDependence, buildMultiTurnItems, stripContext, toSingleTurn,
} from '../src/dataset.mjs';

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

// ---------- 泄漏检测：相似度与两阶段 detector ----------
test('bigram Dice：加两个字的近重复 ≥0.8，换实体的同模板 <0.8', () => {
  const near = textSimilarity('北京的市花是什么？', '请问北京的市花是什么？');
  assert.ok(near >= 0.8, `near=${near}`);
  const sameTpl = textSimilarity('北京的市花是什么？', '上海的市花是什么？');
  assert.ok(sameTpl < 0.8, `sameTpl=${sameTpl}`);
});
test('dice 与 jaccard 取值正确', () => {
  assert.equal(dice(new Set(['a', 'b']), new Set(['a', 'b'])), 1);
  assert.ok(Math.abs(dice(new Set(['a']), new Set(['a', 'b'])) - 2 / 3) < 1e-9);
  assert.equal(ngramJaccard('abc', 'abc', 2), 1);
  assert.ok(editSimilarity('abc', 'abc') === 1);
  assert.ok(editSimilarity('abc', 'axc') > 0.6);
});
test('leakageDetection 同时抓精确与近重复、放过同模板换实体', () => {
  const train = [
    { id: 't1', q: '北京的市花是什么？' },
    { id: 't2', q: '量子计算的基本原理是什么' },
  ];
  const test = [
    { id: 'x1', q: '北京的市花是什么' },            // 标点归一后精确相同
    { id: 'x2', q: '请问北京的市花是什么？' },       // 加两字近重复
    { id: 'x3', q: '上海的市花是什么？' },           // 同模板换实体
    { id: 'x4', q: '量子计算的基本原理是什么？' },    // 精确（标点变体）
  ];
  const r = leakageDetection(train, test, { threshold: 0.8 });
  assert.equal(r.exact.map((f) => f.testId).sort().join(','), 'x1,x4');
  assert.equal(r.near.map((f) => f.testId).join(','), 'x2');
  assert.equal(r.flaggedCount, 3);
  assert.deepEqual(r.clean.map((x) => x.id), ['x3']);
  assert.ok(Math.abs(r.leakRate - 3 / 4) < 1e-9);
});
test('leakageDetection 无泄漏时全保留', () => {
  const r = leakageDetection([{ id: 't', q: '今天天气怎么样' }], [{ id: 'x', q: '推荐一家附近的火锅店' }]);
  assert.equal(r.flaggedCount, 0);
  assert.equal(r.clean.length, 1);
});

// ---------- 确定性 RNG ----------
test('createRng 同 seed 同序列，shuffle 可复现', () => {
  const a = createRng(42);
  const b = createRng(42);
  const seqA = Array.from({ length: 20 }, () => a.next());
  const seqB = Array.from({ length: 20 }, () => b.next());
  assert.deepEqual(seqA, seqB);
  const arr = [1, 2, 3, 4, 5, 6, 7, 8];
  assert.deepEqual(createRng(7).shuffle(arr), createRng(7).shuffle(arr));
  assert.deepEqual(arr, [1, 2, 3, 4, 5, 6, 7, 8]); // 不修改原数组
});

// ---------- 多轮评测构造 ----------
test('核心指代与完整问句的判别', () => {
  assert.equal(detectContextDependence('那它的常住人口有多少？').dependent, true);
  const cues = detectContextDependence('他们两个谁的面积大？').cues;
  assert.ok(cues.some((c) => c.includes('他')));
  assert.equal(detectContextDependence('多少呢？').dependent, true);
  assert.equal(detectContextDependence('北京的常住人口有多少？').dependent, false);
  // 回归：短但完整的“请问深圳的面积是多少？”不能误判为上文依赖
  assert.equal(detectContextDependence('请问深圳的面积是多少？').dependent, false);
});
test('buildMultiTurnItems 保留上下文、标注 coref 与 gold，且确定性', () => {
  const sessions = [{
    id: 's1',
    turns: [
      { role: 'user', content: '北京的市花是什么？' },
      { role: 'assistant', content: '北京的市花是月季。' },
      { role: 'user', content: '那它的市花叫什么？', gold: '月季' },
    ],
  }];
  const a = buildMultiTurnItems(sessions);
  const b = buildMultiTurnItems(sessions);
  assert.deepEqual(a, b);
  assert.equal(a.length, 2);
  const coref = a.find((x) => x.coref);
  assert.ok(coref);
  assert.equal(coref.question, '那它的市花叫什么？');
  assert.equal(coref.answer, '月季');
  assert.equal(coref.context.length, 2);
  assert.equal(coref.context[0].role, 'user');
  const self = a.find((x) => !x.coref);
  assert.equal(self.context.length, 0); // 首个 user 轮之前无对话
  const stripped = stripContext(coref);
  assert.deepEqual(stripped.context, []);
  assert.equal(stripped.question, coref.question);
  assert.deepEqual(toSingleTurn(coref), { id: coref.id, q: coref.question, a: '月季' });
});
test('buildMultiTurnItems 显式 coref 标签优先于启发式', () => {
  const items = buildMultiTurnItems([{
    id: 's',
    turns: [{ role: 'user', content: '一个不带任何线索的问题', coref: true, cues: ['tag'] }],
  }]);
  assert.equal(items[0].coref, true);
  assert.deepEqual(items[0].cues, ['tag']);
});
test('buildMultiTurnItems limit 抽样同 seed 稳定', () => {
  const sessions = Array.from({ length: 30 }, (_, i) => ({
    id: `s${i}`,
    turns: [{ role: 'user', content: `问题${i}` }],
  }));
  const a = buildMultiTurnItems(sessions, { seed: 3, limit: 10 });
  const b = buildMultiTurnItems(sessions, { seed: 3, limit: 10 });
  assert.equal(a.length, 10);
  assert.deepEqual(a.map((x) => x.id), b.map((x) => x.id));
});
