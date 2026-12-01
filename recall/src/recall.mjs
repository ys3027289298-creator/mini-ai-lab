
// 召回差距诊断：确定性分解、延迟预算、评测噪声、高收益占比、指标分层

// 二项分布标准误：噪声由样本数的平方根倒数估出，p 缺省取方差最大的 0.5
export function noise(n, p = 0.5) {
  if (!(n > 0)) return 0;
  return Math.sqrt((p * (1 - p)) / n);
}

// 确定性差距分解：每个因子取它在所有切换顺序下边际效应的均值（Shapley 值）。
// 纯函数、无随机、不依赖样本遍历顺序，同一份结果跑两次给同一组数。
// recalls 为四条配置各自的召回率，配置名直接编码两个因子的开关，不靠位置传参：
//   neither=基线，onlyA/onlyB=只开单个因子，both=两个因子都开
// 因子 A 的贡献 = 均值(onlyA-neither, both-onlyB)；B 同理。残差为 0 才说明没有第三个因素。
export function decompose(recalls, factorA, factorB) {
  const { neither, onlyA, onlyB, both } = recalls;
  const total = both - neither;
  const contribA = ((onlyA - neither) + (both - onlyB)) / 2;
  const contribB = ((onlyB - neither) + (both - onlyA)) / 2;
  return {
    base: neither,
    both,
    total,
    factors: [
      { factor: factorA, contribution: contribA },
      { factor: factorB, contribution: contribB },
    ].sort((a, b) => a.contribution - b.contribution),
    // 残差为 0 才说明没有第三个因素
    residual: total - (contribA + contribB),
  };
}

// 延迟预算下 top_k 能提到几档：余量除以每档延迟，向下取整
export function maxTopK({ currentTopK, currentLatency, budget, perStepLatency }) {
  const headroomMs = budget - currentLatency;
  if (headroomMs <= 0 || !(perStepLatency > 0)) {
    return { maxTopK: currentTopK, extraSteps: 0, headroomMs, usedLatency: currentLatency, slackMs: headroomMs };
  }
  const extraSteps = Math.floor(headroomMs / perStepLatency);
  const usedLatency = currentLatency + extraSteps * perStepLatency;
  return {
    maxTopK: currentTopK + extraSteps,
    extraSteps,
    headroomMs,
    usedLatency,
    slackMs: budget - usedLatency,
  };
}

// top_k 分档曲线：每档的绝对召回、噪声、与上一档的差值，以及差值是否大过噪声。
// levels 为 { topK -> 每查询命中(0/1) 数组 }；同一份数据重复计算结果不变。
export function curve(levels, { z = 1.96 } = {}) {
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  return Object.entries(levels)
    .map(([topK, hits]) => ({ topK: Number(topK), hits }))
    .sort((a, b) => a.topK - b.topK)
    .map((row, i, arr) => {
      const n = row.hits.length;
      const r = mean(row.hits);
      const se = noise(n, r);
      const prev = i ? arr[i - 1] : null;
      const delta = prev ? r - mean(prev.hits) : 0;
      return {
        topK: row.topK,
        n,
        recall: r,
        noise: se,
        deltaFromPrev: delta,
        // 差值不超过噪声区间，说明这一档白提了
        worthIt: prev ? Math.abs(delta) > z * se : true,
      };
    });
}

// 高收益查询占比：提 top_k 后命中改善达到 minGain 的查询比例；超过门槛才值得吃延迟
export function highGainShare(lowHits, highHits, { minGain = 1, threshold = 0.3 } = {}) {
  const n = Math.min(lowHits.length, highHits.length);
  let highGain = 0;
  for (let i = 0; i < n; i++) {
    if (highHits[i] - lowHits[i] >= minGain) highGain++;
  }
  const share = n ? highGain / n : 0;
  return { share, highGainQueries: highGain, n, threshold, shouldRaise: share > threshold };
}

// 两套指标：同配置绝对召回用于回归；大 top_k 理论上限用于判断还剩多少空间
export function headroom(currentHits, ceilingHits) {
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const current = mean(currentHits);
  const ceiling = mean(ceilingHits);
  return {
    absoluteRecall: current,
    ceilingRecall: ceiling,
    // 当前配置相对理论上限的损失
    loss: ceiling - current,
  };
}
