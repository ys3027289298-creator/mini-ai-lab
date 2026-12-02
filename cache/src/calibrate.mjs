
// 阈值反解：误命中率（FPR）随阈值单调不增；给定「误命中可接受率」容忍度 α，
// 在标注的等价/非等价对上扫描阈值，取满足 FPR ≤ α 的最激进（TPR 最高、阈值最低）候选。
// 这把「阈值拍脑袋」变成可复算的标定过程；扫描结果本身用于验证单调性。

// 经验误命中率：非等价对中相似度 ≥ τ 的比例（与缓存的 >= 判定一致）
export function falsePositiveRate(pairs, tau) {
  const neg = pairs.filter((p) => !p.equiv);
  if (neg.length === 0) return 0;
  return neg.filter((p) => p.score >= tau).length / neg.length;
}

export function truePositiveRate(pairs, tau) {
  const pos = pairs.filter((p) => p.equiv);
  if (pos.length === 0) return 0;
  return pos.filter((p) => p.score >= tau).length / pos.length;
}

// 单调校验：τ 上升时 FPR/TPR 不得上升（数值误差容限）。
// 入参 taus 无需排序，函数内部升序扫描；发现 FPR 随 τ 升高反而增大即不单调。
export function assertMonotone(pairs, taus) {
  const sorted = [...taus].sort((a, b) => a - b);
  let prevFpr = Infinity; // 最低阈值对应最高 FPR，首个点不做上升比较
  for (const tau of sorted) {
    const f = falsePositiveRate(pairs, tau);
    if (f > prevFpr + 1e-12) return { ok: false, at: tau, fpr: f, prevFpr };
    prevFpr = f;
  }
  return { ok: true };
}

// 反解唯一阈值。
// pairs: [{ score: number, equiv: boolean }]
// tolerance α: 可接受误命中率（如 0.01 = 1%）
// 返回阈值、该阈值下实测 FPR/TPR、完整扫描表与被边界拒绝/放行的最难负例。
export function calibrateThreshold(pairs, { tolerance = 0.01, gridStep = 0.002, minTau = 0.5, maxTau = 1 } = {}) {
  if (!(tolerance >= 0 && tolerance <= 1)) throw new Error('tolerance 必须在 [0,1]');
  const pos = pairs.filter((p) => p.equiv);
  const neg = pairs.filter((p) => !p.equiv);
  if (neg.length === 0) throw new Error('标定需要至少一个非等价对');

  // 候选阈值：均匀网格 + 所有观测到的分数（保证边界落在真实分数附近）
  const candidates = new Set();
  for (let t = minTau; t <= maxTau + 1e-9; t += gridStep) candidates.add(Number(t.toFixed(4)));
  for (const p of pairs) candidates.add(Number(p.score.toFixed(4)));
  candidates.add(1);
  const taus = [...candidates].sort((a, b) => a - b);

  const sweep = taus.map((tau) => ({
    tau,
    fpr: falsePositiveRate(pairs, tau),
    tpr: truePositiveRate(pairs, tau),
  }));
  for (const row of sweep) row.feasible = row.fpr <= tolerance + 1e-12;

  const feasible = sweep.filter((r) => r.feasible);
  if (feasible.length === 0) {
    // 容忍度极端严格（α=0 且最高负例分数=1）：退到 maxTau，交由上层策略加硬约束
    const top = sweep[sweep.length - 1];
    return { threshold: maxTau, tolerance, fpr: top.fpr, tpr: top.tpr, nPos: pos.length, nNeg: neg.length, sweep, feasible: false };
  }
  // 满足 FPR 上限的候选里，TPR 最高（= 阈值最低的可行边界）；并列取更低阈值
  feasible.sort((a, b) => b.tpr - a.tpr || a.tau - b.tau);
  const chosen = feasible[0];

  const negSorted = [...neg].sort((a, b) => b.score - a.score);
  return {
    threshold: chosen.tau,
    tolerance,
    fpr: chosen.fpr,
    tpr: chosen.tpr,
    nPos: pos.length,
    nNeg: neg.length,
    sweep,
    feasible: true,
    hardestNegatives: negSorted.slice(0, 5).map((p) => ({ score: p.score, a: p.a ?? null, b: p.b ?? null, scene: p.scene ?? null })),
  };
}

// 按「错答代价」给场景定容忍度：代价越高 α 越小、阈值越高。
// cost 为归一化错答代价 0..1（知识问答≈0.1，交易/资金≈1）。
// 采用 α = baseAlpha * (1 - cost) + strictAlpha * cost 的线性插值，
// 并给出对应标定阈值（由调用方对同一 pairs 分别标定）。
export function toleranceForCost(cost, { baseAlpha = 0.05, strictAlpha = 0.001 } = {}) {
  const c = Math.min(1, Math.max(0, Number(cost) || 0));
  return Number((baseAlpha * (1 - c) + strictAlpha * c).toFixed(5));
}

// 阈值随容忍度单调：α 越小，反解阈值越高（在同一标定集上）
export function thresholdByTolerance(pairs, tolerances, opts = {}) {
  return tolerances.map((alpha) => {
    const r = calibrateThreshold(pairs, { ...opts, tolerance: alpha });
    return { tolerance: alpha, threshold: r.threshold, fpr: r.fpr, tpr: r.tpr };
  });
}
