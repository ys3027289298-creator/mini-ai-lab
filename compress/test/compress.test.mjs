
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  seededRandom, fitPCA, project, reconstruct, discardedVarianceRatio,
  fitQuantizer, quantize, dequantize, compressVectors,
  compressionRatio, recallAtK, planCompression,
} from '../src/compress.mjs';

// 低秩结构 + 小噪声：前 rank 个方向携带绝大部分方差
function makeData(n = 400, d = 48, rank = 10, noise = 0.15, seed = 7) {
  const rnd = seededRandom(seed);
  const basis = Array.from({ length: rank }, () =>
    Array.from({ length: d }, () => rnd() - 0.5));
  const vecs = [];
  for (let i = 0; i < n; i++) {
    const v = new Array(d).fill(0);
    for (let r = 0; r < rank; r++) {
      const coef = (rnd() - 0.5) * 2 / Math.sqrt(r + 1);
      for (let j = 0; j < d; j++) v[j] += coef * basis[r][j];
    }
    for (let j = 0; j < d; j++) v[j] += (rnd() - 0.5) * noise;
    vecs.push(v);
  }
  return vecs;
}

test('量化误差不超过步长的一半', () => {
  const vecs = makeData();
  const q = fitQuantizer(vecs, 8);
  for (const v of vecs.slice(0, 50)) {
    const back = dequantize(quantize(v, q), q);
    for (let i = 0; i < v.length; i++) {
      if (v[i] >= q.lo[i] && v[i] <= q.hi[i]) {
        assert.ok(Math.abs(v[i] - back[i]) <= q.step[i] / 2 + 1e-12);
      }
    }
  }
});

test('百分位截断不被离群点带偏', () => {
  const vecs = makeData(200, 8);
  vecs[0] = vecs[0].map(() => 1e6); // 离群点
  const q = fitQuantizer(vecs, 8);
  assert.ok(q.hi[0] < 100); // 用最大最小值的话步长会被拉到 1e6 量级
});

test('压缩率按字节数计算', () => {
  // 1536 维 float32 → 256 维 int8：24 倍
  assert.equal(compressionRatio(1536, 256, 8), 24);
  assert.equal(compressionRatio(1536, 1536, 8), 4);
});

test('PCA 确定性：同数据同种子同结果', () => {
  const vecs = makeData(100, 24);
  assert.deepEqual(fitPCA(vecs, 8), fitPCA(vecs, 8));
});

test('丢弃方差占比随保留维度下降', () => {
  const vecs = makeData(200, 48);
  const pca = fitPCA(vecs, 48);
  const d8 = discardedVarianceRatio(pca, 8);
  const d16 = discardedVarianceRatio(pca, 16);
  assert.ok(d8 >= 0 && d8 <= 1);
  assert.ok(d16 < d8);
  assert.ok(d16 < 0.05); // 秩 10 的数据，16 维几乎不丢方差
});

test('降维后重建接近原向量', () => {
  const vecs = makeData(100, 48);
  const pca = fitPCA(vecs, 24);
  const r = reconstruct(project(vecs[0], pca, 24), pca, 24);
  const err = Math.sqrt(r.reduce((a, x, i) => a + (x - vecs[0][i]) ** 2, 0));
  const scale = Math.sqrt(vecs[0].reduce((a, x) => a + x * x, 0));
  assert.ok(err / scale < 0.1);
});

test('两种顺序结果不同', () => {
  const vecs = makeData(100, 24);
  const a = compressVectors(vecs, { dim: 8, bits: 8, order: 'pca-first' });
  const b = compressVectors(vecs, { dim: 8, bits: 8, order: 'quantize-first' });
  assert.notDeepEqual(a.recon[0], b.recon[0]);
});

test('8 位量化召回损失明显小于 4 位', () => {
  const vecs = makeData(200, 48);
  const q8 = compressVectors(vecs, { dim: 16, bits: 8 });
  const q4 = compressVectors(vecs, { dim: 16, bits: 4 });
  const l8 = 1 - recallAtK(vecs, q8.recon, { k: 10 });
  const l4 = 1 - recallAtK(vecs, q4.recon, { k: 10 });
  assert.ok(l8 < 0.05);
  assert.ok(l4 > l8);
});

test('参数规划满足召回损失上界且确定性', () => {
  const vecs = makeData();
  const opts = { targetDim: 10, bits: 8, maxRecallLoss: 0.2, k: 10 };
  const p1 = planCompression(vecs, opts);
  const p2 = planCompression(vecs, opts);
  assert.deepEqual(p1, p2); // 同一数据集跑两次给同样的压缩参数
  assert.ok(p1.met);
  assert.ok(p1.recallLoss <= 0.2);
  assert.equal(p1.bits, 8);
});

test('样本估计与全量实测误差不超过两成', () => {
  const vecs = makeData();
  const plan = planCompression(vecs, { targetDim: 10, bits: 8, maxRecallLoss: 0.2, k: 10 });
  const full = compressVectors(vecs, plan);
  const actual = 1 - recallAtK(vecs, full.recon, { k: 10 });
  const diff = Math.abs(plan.recallLoss - actual);
  assert.ok(diff <= 0.2 * Math.max(plan.recallLoss, actual) + 0.02,
    `估计 ${plan.recallLoss} vs 实测 ${actual}`);
});

test('上界收紧时维度只增不减', () => {
  const vecs = makeData();
  const loose = planCompression(vecs, { targetDim: 8, bits: 8, maxRecallLoss: 0.5 });
  const tight = planCompression(vecs, { targetDim: 8, bits: 8, maxRecallLoss: 0.01 });
  assert.ok(tight.dim >= loose.dim);
  assert.ok(tight.compressionRatio <= loose.compressionRatio);
});
