
// 向量压缩：PCA 降维 + 标量量化，压缩率与召回损失一起评估
// 全程不用 Math.random，同一数据集跑两次得到同样的压缩参数

// 确定性伪随机（固定种子的 mulberry32），只用于幂迭代的初始向量
export function seededRandom(seed = 42) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function norm(v) {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  return Math.sqrt(s);
}

// PCA：协方差矩阵 + 幂迭代 + 收缩，逐个取主成分
// 前 m 个成分只依赖前 m 次迭代，所以按大维度拟合再截断，与直接拟合小维度完全一致
export function fitPCA(vectors, dims, { seed = 42, iterations = 100 } = {}) {
  const n = vectors.length, d = vectors[0].length;
  const m = Math.min(dims, d);
  const mean = new Array(d).fill(0);
  for (const v of vectors) for (let i = 0; i < d; i++) mean[i] += v[i] / n;

  const cov = new Float64Array(d * d);
  const centered = new Array(d);
  for (const v of vectors) {
    for (let i = 0; i < d; i++) centered[i] = v[i] - mean[i];
    for (let i = 0; i < d; i++) {
      const ci = centered[i];
      if (ci === 0) continue;
      for (let j = 0; j <= i; j++) cov[i * d + j] += ci * centered[j];
    }
  }
  for (let i = 0; i < d; i++) {
    for (let j = 0; j <= i; j++) {
      cov[i * d + j] /= n;
      cov[j * d + i] = cov[i * d + j];
    }
  }
  let totalVariance = 0;
  for (let i = 0; i < d; i++) totalVariance += cov[i * d + i];

  const rnd = seededRandom(seed);
  const components = [], eigenvalues = [];
  const matVec = (v) => {
    const w = new Array(d).fill(0);
    for (let i = 0; i < d; i++) {
      let s = 0;
      for (let j = 0; j < d; j++) s += cov[i * d + j] * v[j];
      w[i] = s;
    }
    return w;
  };
  for (let c = 0; c < m; c++) {
    let v = Array.from({ length: d }, () => rnd() - 0.5);
    const nv = norm(v);
    v = v.map((x) => x / nv);
    for (let it = 0; it < iterations; it++) {
      const w = matVec(v);
      const nw = norm(w);
      if (nw < 1e-12) break; // 剩余方向已无方差
      v = w.map((x) => x / nw);
    }
    const w = matVec(v);
    let lambda = 0;
    for (let i = 0; i < d; i++) lambda += v[i] * w[i];
    components.push(v);
    eigenvalues.push(lambda);
    for (let i = 0; i < d; i++) {
      for (let j = 0; j <= i; j++) {
        cov[i * d + j] -= lambda * v[i] * v[j];
        cov[j * d + i] = cov[i * d + j];
      }
    }
  }
  return { mean, components, eigenvalues, totalVariance, dim: d };
}

export function project(vec, pca, dims = pca.components.length) {
  const out = new Array(dims);
  for (let c = 0; c < dims; c++) {
    const comp = pca.components[c];
    let s = 0;
    for (let i = 0; i < vec.length; i++) s += (vec[i] - pca.mean[i]) * comp[i];
    out[c] = s;
  }
  return out;
}

export function reconstruct(codes, pca, dims = codes.length) {
  const out = pca.mean.slice();
  for (let c = 0; c < dims; c++) {
    const comp = pca.components[c], w = codes[c];
    for (let i = 0; i < out.length; i++) out[i] += w * comp[i];
  }
  return out;
}

// 被丢弃的主成分方差占比，是降维造成召回损失的上界估计
export function discardedVarianceRatio(pca, dims) {
  if (pca.totalVariance === 0) return 0;
  let kept = 0;
  for (let i = 0; i < Math.min(dims, pca.eigenvalues.length); i++) kept += pca.eigenvalues[i];
  return Math.max(0, 1 - kept / pca.totalVariance);
}

// 标量量化：数值范围用百分位截断估计，避免离群点把步长带偏
// 步长 = 范围 / 量化级数，范围内单点误差上界 = 步长 / 2
export function fitQuantizer(vectors, bits, { percentile = 0.01 } = {}) {
  const levels = 2 ** bits - 1;
  const n = vectors.length, d = vectors[0].length;
  const lo = new Array(d), hi = new Array(d), step = new Array(d);
  for (let i = 0; i < d; i++) {
    const col = vectors.map((v) => v[i]).sort((a, b) => a - b);
    lo[i] = col[Math.floor(percentile * (n - 1))];
    hi[i] = col[Math.ceil((1 - percentile) * (n - 1))];
    step[i] = hi[i] > lo[i] ? (hi[i] - lo[i]) / levels : 1;
  }
  return { bits, levels, lo, hi, step };
}

export function quantize(vec, q) {
  return vec.map((x, i) => {
    const c = Math.round((x - q.lo[i]) / q.step[i]);
    return Math.min(q.levels, Math.max(0, c));
  });
}

export function dequantize(codes, q) {
  return codes.map((c, i) => q.lo[i] + c * q.step[i]);
}

// 两种顺序结果不同：先量化会把量化噪声带进 PCA 的协方差，通常先降维再量化更稳
export function compressVectors(vectors, { dim, bits, order = 'pca-first', percentile = 0.01, seed = 42 }) {
  if (order === 'pca-first') {
    const pca = fitPCA(vectors, dim, { seed });
    const reduced = vectors.map((v) => project(v, pca, dim));
    const quantizer = fitQuantizer(reduced, bits, { percentile });
    const recon = reduced.map((r) => reconstruct(dequantize(quantize(r, quantizer), quantizer), pca, dim));
    return { order, dim, bits, pca, quantizer, recon };
  }
  const quantizer = fitQuantizer(vectors, bits, { percentile });
  const deq = vectors.map((v) => dequantize(quantize(v, quantizer), quantizer));
  const pca = fitPCA(deq, dim, { seed });
  const reduced = deq.map((v) => project(v, pca, dim));
  const recon = reduced.map((r) => reconstruct(r, pca, dim));
  return { order, dim, bits, pca, quantizer, recon };
}

// 压缩率 = 原始字节 / 压缩后字节（float32 → 每维 bits 位，基矩阵等开销随库规模摊薄，不计）
export function compressionRatio(origDim, dim, bits) {
  return (origDim * 32) / (dim * bits);
}

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function topKIds(query, vectors, k) {
  const scored = vectors.map((v, id) => ({ id, s: cosine(query, v) }));
  scored.sort((a, b) => b.s - a.s || a.id - b.id); // 同分按 id 决胜，保证确定性
  return scored.slice(0, k).map((x) => x.id);
}

// 召回率 = 压缩后 top-k 与原始 top-k 的交集占比，对查询集取平均
export function recallAtK(original, reconstructed, { k = 10, queryIds } = {}) {
  const ids = queryIds ?? original.map((_, i) => i);
  if (!ids.length) return 0;
  let sum = 0;
  for (const qi of ids) {
    const a = new Set(topKIds(original[qi], original, k));
    const b = topKIds(original[qi], reconstructed, k);
    let hit = 0;
    for (const id of b) if (a.has(id)) hit++;
    sum += hit / k;
  }
  return sum / ids.length;
}

// 参数规划：给目标维度、量化位数、召回损失上界，产出满足上界的最省参数
// 降维的边际损失随维度下降而加速，所以从目标维度起只向上调维度；位数损失在 8 位附近才明显，位数不动
export function planCompression(vectors, {
  targetDim, bits, maxRecallLoss, k = 10, queryCount = 64, percentile = 0.01, seed = 42,
} = {}) {
  const n = vectors.length, origDim = vectors[0].length;
  // 确定性查询抽样：等距取，不碰随机数
  const stride = Math.max(1, Math.floor(n / queryCount));
  const queryIds = [];
  for (let i = 0; i < n; i += stride) queryIds.push(i);

  const dimStep = Math.max(1, Math.round(targetDim / 4));
  const candidates = [];
  for (let d = targetDim; d < origDim && candidates.length < 8; d += dimStep) candidates.push(d);
  candidates.push(origDim);

  let best = null;
  for (const dim of candidates) {
    for (const order of ['pca-first', 'quantize-first']) {
      const r = compressVectors(vectors, { dim, bits, order, percentile, seed });
      const recallLoss = 1 - recallAtK(vectors, r.recon, { k, queryIds });
      const plan = {
        dim, bits, order, percentile,
        compressionRatio: compressionRatio(origDim, dim, bits),
        recallLoss,
        discardedVariance: discardedVarianceRatio(r.pca, dim),
        quantStepMax: Math.max(...r.quantizer.step),
        queries: queryIds.length,
        met: recallLoss <= maxRecallLoss,
      };
      if (plan.met) return plan; // 维度从小到大，第一个达标的就是最省的
      if (!best || plan.recallLoss < best.recallLoss) best = plan;
    }
  }
  return best; // 上界达不到时返回损失最小的参数，met=false
}
