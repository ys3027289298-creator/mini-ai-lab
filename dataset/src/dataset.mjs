
// 评测集：划分、去重、泄漏检测、难度分层
export function split(items, { ratio = 0.8, seed = 1 } = {}) {
  // 确定性划分：同一个 seed 每次切出同一批
  let h = seed;
  const keyed = items.map((x) => {
    h = (h * 1103515245 + 12345) >>> 0;
    return { x, k: h % 1000 };
  }).sort((a, b) => a.k - b.k);
  const cut = Math.floor(items.length * ratio);
  return { train: keyed.slice(0, cut).map((e) => e.x), test: keyed.slice(cut).map((e) => e.x) };
}

// 去重：归一化后比较，空白和标点不算差异
export function normalize(text) {
  return String(text ?? '').toLowerCase().replace(/[\s\p{P}]+/gu, '');
}

export function dedupe(items, keyOf = (x) => x.q) {
  const seen = new Set();
  const kept = [];
  const dropped = [];
  for (const it of items) {
    const k = normalize(keyOf(it));
    if (seen.has(k)) { dropped.push(it); continue; }
    seen.add(k);
    kept.push(it);
  }
  return { kept, dropped };
}

// 泄漏：测试集的问题在训练集里出现过就是泄漏
export function leaked(train, test, keyOf = (x) => x.q) {
  const set = new Set(train.map((x) => normalize(keyOf(x))));
  return test.filter((x) => set.has(normalize(keyOf(x))));
}

// 分层粒度：每层最小样本量由想检测的最小差距反推
// 两个比例之差的双样本检验：n = 2·z²·p(1-p)/d²，差距减半样本量变四倍
export function minStratumSize(diff, { z = 1.96, p = 0.5 } = {}) {
  if (!(diff > 0)) return Infinity;
  return Math.ceil((2 * z * z * p * (1 - p)) / (diff * diff));
}

// 分层方案：总量和最小差距定每层样本量，进而定最多能分几层
// 800 条想检测 0.12 的差距 → 每层 160、最多 5 层，实际可检测约 0.11
export function stratificationPlan(total, diff, { z = 1.96, p = 0.5 } = {}) {
  const need = minStratumSize(diff, { z, p });
  const maxStrata = Math.max(1, Math.floor(total / need));
  const perStratum = Math.floor(total / maxStrata);
  const detectable = z * Math.sqrt((2 * p * (1 - p)) / perStratum);
  return { maxStrata, perStratum, detectable };
}

// 泄漏报告：归一化后与训练集比对，命中即剔除，剔除比例过高则评测集不可信
export function leakageReport(evalSet, trainSet, keyOf = (x) => x.q, { maxRatio = 0.05 } = {}) {
  const trainKeys = new Set(trainSet.map((x) => normalize(keyOf(x))));
  const kept = [];
  const dropped = [];
  for (const it of evalSet) {
    (trainKeys.has(normalize(keyOf(it))) ? dropped : kept).push(it);
  }
  const ratio = evalSet.length === 0 ? 0 : dropped.length / evalSet.length;
  return { kept, dropped, ratio, trustworthy: ratio <= maxRatio };
}

// 难样本：另维护一小批测能力上限，默认占评测集一成
// 贴近线上的主集测「线上表现」，这批测「能力边界」，两者分开报分
export function hardSetSize(total, { ratio = 0.1 } = {}) {
  if (total <= 0) return 0;
  return Math.max(1, Math.round(total * ratio));
}

// 分层：按难度分桶，统计每桶样本数，太少说明该层覆盖不足
export function stratify(items, keyOf = (x) => x.level) {
  const m = new Map();
  for (const it of items) {
    const k = keyOf(it);
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()].map(([level, n]) => ({ level, n })).sort((a, b) => a.level - b.level);
}
