
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sigmoid, normalizeScores, cutByThreshold, diversify, stableSort,
  hashString, createRng, canonicalJson, contentFingerprint, identityKey,
  compareRanked, deterministicSort, sampleRanking, bucketSeed, bucketedRanking,
  rerank, rerankBatch, batchOrderKeys,
} from '../src/rerank.mjs';
import { ndcgAtK, passesLossBudget } from '../../eval/src/eval.mjs';

test('sigmoid 中点为 0.5', () => {
  assert.equal(sigmoid(0), 0.5);
});
test('sigmoid 单调', () => {
  assert.ok(sigmoid(2) > sigmoid(1));
});
test('归一化到 0-1', () => {
  const r = normalizeScores([{ score: 1 }, { score: 3 }]);
  assert.equal(r[0].norm, 0);
  assert.equal(r[1].norm, 1);
});
test('全同分给 0.5', () => {
  assert.equal(normalizeScores([{ score: 2 }, { score: 2 }])[0].norm, 0.5);
});
test('阈值截断', () => {
  const r = cutByThreshold([{ norm: 0.9 }, { norm: 0.1 }], 0.5);
  assert.equal(r.length, 1);
});
test('缺字段按 0 处理', () => {
  assert.equal(cutByThreshold([{}], 0.1).length, 0);
});

test('同源第二条被降权', () => {
  const r = diversify([
    { id: 1, source: 'a', score: 1 },
    { id: 2, source: 'a', score: 0.9 },
    { id: 3, source: 'b', score: 0.8 },
  ]);
  assert.equal(r[0].id, 1);
  assert.equal(r[1].id, 3);
});
test('惩罚系数可调', () => {
  const r = diversify([{ id: 1, source: 'a', score: 1 }, { id: 2, source: 'a', score: 0.9 }], { penalty: 0.1 });
  assert.ok(r[1].score < 0.1);
});

test('同分保持原序', () => {
  const r = stableSort([{ id: 1, score: 1 }, { id: 2, score: 1 }]);
  assert.deepEqual(r.map((x) => x.id), [1, 2]);
});
test('高分在前', () => {
  const r = stableSort([{ id: 1, score: 1 }, { id: 2, score: 9 }]);
  assert.equal(r[0].id, 2);
});

// ---------- 确定性基础 ----------

test('hashString 稳定且不同串不同值', () => {
  assert.equal(hashString('rerank'), hashString('rerank'));
  assert.equal(typeof hashString('x'), 'number');
  assert.notEqual(hashString('a'), hashString('b'));
});

test('canonicalJson 与键顺序无关', () => {
  assert.equal(canonicalJson({ a: 1, b: { c: 2, d: 3 } }), canonicalJson({ b: { d: 3, c: 2 }, a: 1 }));
  assert.equal(canonicalJson([1, 2]), '[1,2]');
});

test('createRng 同种子同序列、不同种子不同', () => {
  const a = createRng(42), b = createRng(42), c = createRng(43);
  const sa = [a(), a(), a()], sb = [b(), b(), b()], sc = [c(), c(), c()];
  assert.deepEqual(sa, sb);
  assert.notDeepEqual(sa, sc);
  assert.ok(sa.every((x) => x >= 0 && x < 1));
});

test('contentFingerprint 剔除打分字段且与键序无关', () => {
  const f1 = contentFingerprint({ title: 'a', score: 1, norm: 0.5 });
  const f2 = contentFingerprint({ title: 'a', score: 99, norm: 0.1 });
  assert.equal(f1, f2);
  const f3 = contentFingerprint({ title: 'a', body: 'x' });
  const f4 = contentFingerprint({ body: 'x', title: 'a' });
  assert.equal(f3, f4);
  assert.notEqual(contentFingerprint({ title: 'a' }), contentFingerprint({ title: 'b' }));
});

test('identityKey 有 id 用 id、无 id 用内容指纹', () => {
  assert.equal(identityKey({ id: 7 }), 'id:number:7');
  assert.equal(identityKey({ id: '7' }), 'id:string:7'); // 类型前缀防碰撞
  assert.ok(identityKey({ title: 'x' }).startsWith('fp:'));
  assert.equal(identityKey({ title: 'x' }), identityKey({ title: 'x' }));
});

// ---------- tie-breaker 规则：对输入排列不变 ----------

test('同分按稳定 id 升序，与输入顺序无关', () => {
  const a = deterministicSort([{ id: 2, score: 1 }, { id: 1, score: 1 }, { id: 3, score: 1 }]);
  const b = deterministicSort([{ id: 3, score: 1 }, { id: 1, score: 1 }, { id: 2, score: 1 }]);
  assert.deepEqual(a.map((x) => x.id), [1, 2, 3]);
  assert.deepEqual(b.map((x) => x.id), [1, 2, 3]);
});

test('无稳定 id 的同分条目按内容指纹定序且乱序不变', () => {
  const items = [
    { title: '苹果', score: 5 },
    { title: '香蕉', score: 5 },
    { title: '橙子', score: 5 },
  ];
  const order = (arr) => deterministicSort(arr).map((x) => x.title);
  const base = order(items);
  assert.equal(base.length, 3);
  assert.ok(items.every((x) => base.includes(x.title))); // 不丢项、不增项
  // 期望顺序就是指纹升序（tie 规则的第 3 条）
  const expected = [...items].sort((a, b) => (contentFingerprint(a) < contentFingerprint(b) ? -1 : 1)).map((x) => x.title);
  assert.deepEqual(base, expected);
  // 多种确定性置换（模拟并发召回到达顺序）都收敛到同一顺序
  const perms = [
    [items[2], items[0], items[1]],
    [items[1], items[2], items[0]],
    [items[0], items[2], items[1]],
    [items[1], items[0], items[2]],
  ];
  for (const shuffled of perms) assert.deepEqual(order(shuffled), base);
});

test('有 id 与无 id 混排时 id 类按 id 在前、无 id 走指纹', () => {
  const r = deterministicSort([
    { title: '无id内容', score: 1 },
    { id: 'z', score: 1 },
    { id: 'a', score: 1 },
  ]).map((x) => x.id ?? x.title);
  assert.deepEqual(r, ['a', 'z', '无id内容']);
});

test('数字 id 按数值序而非字典序', () => {
  const r = deterministicSort([{ id: 100, score: 1 }, { id: 2, score: 1 }, { id: 1, score: 1 }]).map((x) => x.id);
  assert.deepEqual(r, [1, 2, 100]);
});

test('compareRanked 分数优先于 tie 键', () => {
  assert.ok(compareRanked({ id: 1, score: 1 }, { id: 9, score: 2 }) > 0);
  assert.ok(compareRanked({ id: 9, score: 2 }, { id: 1, score: 1 }) < 0);
});

test('非有限分数按 0 处理不崩', () => {
  const r = deterministicSort([{ id: 1, score: 'bad' }, { id: 2, score: 3 }]);
  assert.deepEqual(r.map((x) => x.id), [2, 1]);
});

test('stableSort 同分不再保留输入下标序而是身份序', () => {
  const r = stableSort([{ id: 9, score: 1 }, { id: 2, score: 1 }]);
  assert.deepEqual(r.map((x) => x.id), [2, 9]);
});

// ---------- diversify 对召回乱序不变 ----------

test('diversify 输出对输入排列不变（含每条惩罚分）', () => {
  const items = [
    { id: 'a1', source: 'a', score: 1.0 },
    { id: 'a2', source: 'a', score: 0.9 },
    { id: 'b1', source: 'b', score: 0.8 },
    { id: 'a3', source: 'a', score: 0.7 },
  ];
  const snap = (arr) => diversify(arr).map((x) => [x.id, Number(x.score.toFixed(6))]);
  const base = snap(items);
  const reversed = snap([...items].reverse());
  assert.deepEqual(reversed, base);
  const rotated = snap([items[2], items[0], items[3], items[1]]);
  assert.deepEqual(rotated, base);
  // 同源内按原始分定惩罚层级：a1 不被降权，a2 乘 0.5，a3 乘 0.25
  const byId = Object.fromEntries(diversify(items).map((x) => [x.id, x.score]));
  assert.equal(byId.a1, 1);
  assert.ok(Math.abs(byId.a2 - 0.45) < 1e-9);
  assert.ok(Math.abs(byId.a3 - 0.175) < 1e-9);
});

// ---------- 采样模式 ----------

test('temperature=0 的 sampleRanking 等价确定性排序', () => {
  const items = [{ id: 2, score: 1 }, { id: 1, score: 1 }];
  assert.deepEqual(sampleRanking(items, { temperature: 0 }).map((x) => x.id), [1, 2]);
});

test('sampled 模式注入种子可复现', () => {
  const items = Array.from({ length: 12 }, (_, i) => ({ id: i, score: 5 - (i % 4) * 0.2 }));
  const a = sampleRanking(items, { temperature: 1.5, rng: createRng(123) }).map((x) => x.id);
  const b = sampleRanking(items, { temperature: 1.5, rng: createRng(123) }).map((x) => x.id);
  assert.deepEqual(a, b);
});

test('bucketSeed 同 用户+查询 稳定、换用户变化', () => {
  assert.equal(bucketSeed({ userId: 'u1', queryId: 'q1' }), bucketSeed({ userId: 'u1', queryId: 'q1' }));
  assert.notEqual(bucketSeed({ userId: 'u1', queryId: 'q1' }), bucketSeed({ userId: 'u2', queryId: 'q1' }));
  assert.notEqual(bucketSeed({ userId: 'u1', queryId: 'q1' }), bucketSeed({ userId: 'u1', queryId: 'q2' }));
});

test('bucketedRanking 同桶重复一致且对输入乱序不变', () => {
  const items = Array.from({ length: 8 }, (_, i) => ({ id: `d${i}`, score: 1 })); // 全同分，噪声决定顺序
  const seed = bucketSeed({ userId: 'u1', queryId: 'q1' });
  const a = bucketedRanking(items, { seed, temperature: 1 }).map((x) => x.id);
  const b = bucketedRanking([...items].reverse(), { seed, temperature: 1 }).map((x) => x.id);
  const c = bucketedRanking(items, { seed, temperature: 1 }).map((x) => x.id);
  assert.deepEqual(b, a);
  assert.deepEqual(c, a);
});

test('bucketed 不同用户在同分场景产生不同顺序（随机性显式分桶）', () => {
  const items = Array.from({ length: 6 }, (_, i) => ({ id: `d${i}`, score: 1 }));
  const orders = new Set();
  for (let u = 0; u < 80; u++) {
    const seed = bucketSeed({ userId: `user-${u}`, queryId: 'explore-q' });
    orders.add(bucketedRanking(items, { seed, temperature: 1 }).map((x) => x.id).join(','));
  }
  assert.ok(orders.size >= 5, `跨用户应出现多种顺序，实际 ${orders.size}`);
});

// ---------- 端到端验收：同一批查询重排两次顺序相同 ----------

function makeBatch() {
  return [
    {
      id: 'q1', userId: 'u-a',
      candidates: [
        { id: 'd1', source: 'search', score: 0.9 },
        { id: 'd2', source: 'vector', score: 0.9 }, // 同分 → id 决胜
        { id: 'd3', source: 'search', score: 0.8 },
        { title: '无稳定id的内容A', source: 'graph', score: 0.8 },
        { id: 'd4', source: 'popular', score: 0.7 },
      ],
    },
    {
      id: 'q2', userId: 'u-b',
      candidates: [
        { id: 'x9', source: 'vector', score: 0.5 },
        { id: 'x1', source: 'search', score: 0.5 },
        { title: '条目-阿尔法', source: 'graph', score: 0.5 },
        { title: '条目-贝塔', source: 'graph', score: 0.5 },
        { id: 'x2', source: 'popular', score: 0.4 },
      ],
    },
    {
      id: 'q3',
      candidates: [
        { id: 100, source: 's', score: 1 },
        { id: 2, source: 's', score: 1 },
        { id: 1, source: 's', score: 1 },
      ],
    },
  ];
}

test('验收：同一批查询默认确定性重排两次，键顺序完全相同', () => {
  const batch = makeBatch();
  const run1 = batchOrderKeys(batch);
  const run2 = batchOrderKeys(batch);
  assert.deepEqual(run2, run1);
  // 顺带断言每个查询的结果都非空且包含全部候选
  assert.equal(run1.length, 3);
  assert.equal(run1[0].length, 5);
  assert.equal(run1[1].length, 5);
  assert.equal(run1[2].length, 3);
});

test('验收：候选以任意并发召回乱序传入，结果顺序不变', () => {
  const batch = makeBatch();
  const baseline = batchOrderKeys(batch);
  // 用固定伪随机置换模拟各路召回并发完成的不同到达顺序
  const permute = (arr, seed) => {
    const a = [...arr];
    let h = seed;
    for (let i = a.length - 1; i > 0; i--) {
      h = (h * 1103515245 + 12345) >>> 0;
      const j = h % (i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  for (let round = 0; round < 10; round++) {
    const shuffled = batch.map((q, qi) => ({ ...q, candidates: permute(q.candidates, 1000 + round * 31 + qi) }));
    assert.deepEqual(batchOrderKeys(shuffled), baseline, `第 ${round} 轮乱序不一致`);
  }
});

test('默认确定性路径不调用 Math.random', () => {
  const original = Math.random;
  Math.random = () => { throw new Error('确定性重排路径不应使用 Math.random'); };
  try {
    const batch = makeBatch();
    assert.deepEqual(batchOrderKeys(batch), batchOrderKeys(batch));
  } finally {
    Math.random = original;
  }
});

test('rerank 支持 normalize + threshold 管线且结果确定', () => {
  const q = { id: 'qn' };
  const cands = [{ id: 1, score: 0 }, { id: 2, score: 10 }, { id: 3, score: 5 }];
  const r1 = rerank(q, cands, { normalize: true, threshold: 0.4, diversify: false });
  const r2 = rerank(q, cands, { normalize: true, threshold: 0.4, diversify: false });
  assert.deepEqual(r1.map((x) => x.id), [2, 3]);
  assert.deepEqual(r2.map((x) => x.id), r1.map((x) => x.id));
});

test('bucketed 端到端：同用户两次一致，且批量接口带回身份键', () => {
  const batch = [
    { id: 'bq1', userId: 'u1', candidates: [{ id: 'a', score: 1 }, { id: 'b', score: 1 }, { id: 'c', score: 1 }] },
  ];
  const opts = { mode: 'bucketed', diversify: false, temperature: 1 };
  const r1 = rerankBatch(batch, opts);
  const r2 = rerankBatch(batch, opts);
  assert.deepEqual(r2[0].keys, r1[0].keys);
  assert.equal(r1[0].userId, 'u1');
  assert.ok(r1[0].keys.every((k) => k.startsWith('id:')));
});

// ---------- 效果损失门禁 ----------

test('NDCG@k 完美排序为 1、全不相关为 0', () => {
  const rel = { d1: 3, d2: 2, d3: 1 };
  assert.equal(ndcgAtK(['d1', 'd2', 'd3'], rel, 3), 1);
  assert.equal(ndcgAtK(['d9'], rel, 3), 0);
  const reversed = ndcgAtK(['d3', 'd2', 'd1'], rel, 3);
  assert.ok(reversed < 1 && reversed > 0.5);
});

test('20% 损失预算门禁', () => {
  assert.equal(passesLossBudget(0.9, 0.72, 0.2), true); // 恰好 -20%
  assert.equal(passesLossBudget(0.9, 0.71, 0.2), false); // 损失 21.1%
  assert.equal(passesLossBudget(0.8, 0.9, 0.2), true); // 确定性更优
});
