//
// 估算校准：对照真实分词器样本，给出 ±20% 误差包络与安全系数
//

import { estimateTokens } from './budget.mjs';

// samples: [{ text, actual }]。返回偏差、MAPE、以及把上限压到 +20% 所需的安全系数
export function calibrate(samples, tolerance = 0.2) {
  if (!Array.isArray(samples) || samples.length === 0) {
    return { n: 0, medianBias: 0, mape: 0, safetyFactor: 1, withinTolerance: true };
  }
  const ratios = [], errors = [];
  for (const { text, actual } of samples) {
    const est = estimateTokens(text);
    const a = Math.max(1, actual);
    ratios.push(est / a);
    errors.push(Math.abs(est - actual) / a);
  }
  ratios.sort((a, b) => a - b);
  errors.sort((a, b) => a - b);
  const medianBias = ratios[Math.floor(ratios.length / 2)] - 1;
  const mape = errors.reduce((a, e) => a + e, 0) / errors.length;
  // 安全系数：让 P90 估算不超过真实值的 1+tolerance
  const p90 = ratios[Math.floor(ratios.length * 0.9)] ?? ratios[ratios.length - 1];
  const safetyFactor = p90 > 1 + tolerance ? (1 + tolerance) / p90 : 1;
  const worst = ratios.reduce((m, r) => Math.max(m, Math.abs(r - 1)), 0);
  return {
    n: samples.length,
    medianBias: round6(medianBias),
    mape: round6(mape),
    worstCaseError: round6(worst),
    safetyFactor: round6(safetyFactor),
    withinTolerance: worst <= tolerance,
    tolerance,
  };
}

// 成本估算的 ±20% 区间：输入估算乘安全系数后给出上下界
export function costEnvelope(estimatedCost, { tolerance = 0.2 } = {}) {
  return {
    low: round6(estimatedCost * (1 - tolerance)),
    point: round6(estimatedCost),
    high: round6(estimatedCost * (1 + tolerance)),
  };
}

function round6(x) {
  return Math.round(x * 1e6) / 1e6;
}
