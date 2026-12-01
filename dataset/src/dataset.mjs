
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

// 分层：按难度分桶，统计每桶样本数，太少说明该层覆盖不足
export function stratify(items, keyOf = (x) => x.level) {
  const m = new Map();
  for (const it of items) {
    const k = keyOf(it);
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()].map(([level, n]) => ({ level, n })).sort((a, b) => a.level - b.level);
}
