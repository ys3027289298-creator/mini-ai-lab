
// 审核侧：抽样批次、不合格率、问题分类汇总、自动校验覆盖率。
// 数据来自定时任务生成的抽样批次与审核台账；这里只做可重放的纯计算。

// 比例：分母为 0 时按 0 处理，避免定时任务空批次算出 NaN
export function ratio(part, whole) {
  const w = Number(whole) || 0;
  if (w === 0) return 0;
  return Number(part) / w;
}

// 不合格率 = 不合格条数 / 抽样条数。审核抽了 500 条、不合格 87 条 => 0.174
export function defectRate(sampled, invalid) {
  return ratio(invalid, sampled);
}

// 问题分类汇总：入参可以是 { lost_information: 51, over_edited: 22, factual_error: 14 }
// 也可以是 [{ key, count }]。返回每类条数、占不合格总数的比例与合计，
// 合计必须等于不合格总数，三类问题的台账要对得上。
export function summarizeCategories(counts) {
  const entries = Array.isArray(counts)
    ? counts.map((c) => [c.key, Number(c.count) || 0])
    : Object.entries(counts ?? {}).map(([key, n]) => [key, Number(n) || 0]);
  const total = entries.reduce((sum, [, n]) => sum + n, 0);
  const categories = entries.map(([key, count]) => ({
    key,
    count,
    share: total === 0 ? 0 : count / total,
  }));
  return { total, categories };
}

// 定时任务按批次大小抽样：batchSize 是每批抽多少，抽得少发现得慢。
// 这里做等距系统抽样，保证批次覆盖整段记录而不是只取开头；
// 同样的记录与批次大小永远得到同样的下标（重放一致，不含随机数）。
export function buildBatch(records, batchSize) {
  const all = [...(records ?? [])];
  const n = all.length;
  const size = Math.max(0, Math.min(Math.floor(Number(batchSize) || 0), n));
  if (size === 0) return { size: 0, indices: [], records: [] };
  if (size === n) {
    return { size: n, indices: all.map((_, i) => i), records: all.slice() };
  }
  const indices = [];
  const step = n / size;
  for (let k = 0; k < size; k++) {
    const i = Math.floor(k * step);
    if (indices[indices.length - 1] !== i) indices.push(i);
  }
  // 极端情况下去重后可能少一个，补齐到 size 个合法下标
  let cursor = 0;
  while (indices.length < size && cursor < n) {
    if (!indices.includes(cursor)) indices.push(cursor);
    cursor++;
  }
  indices.sort((a, b) => a - b);
  return { size: indices.length, indices, records: indices.map((i) => all[i]) };
}

// 一轮要跑多少批才能覆盖全部记录：批次大小越小，轮次越多、发现越慢
export function roundsNeeded(total, batchSize) {
  const size = Number(batchSize) || 0;
  if (size <= 0) return total === 0 ? 0 : Infinity;
  return Math.ceil((Number(total) || 0) / size);
}

// 自动校验覆盖率：已经自动化的校验数 / 三条必备校验总数。
// 上线时只有数字保留一条落地：1/3 ≈ 0.33，按十分位取整就是“三成”。
// percent 是整数百分比（33），cheng 是中文口语的“成”数（3 成）。
export function validationCoverage(implementedChecks, requiredChecks) {
  const done = new Set(implementedChecks ?? []);
  const required = [...(requiredChecks ?? [])];
  const covered = required.filter((c) => done.has(c)).length;
  const ratioValue = required.length === 0 ? 1 : covered / required.length;
  return {
    covered,
    required: required.length,
    ratio: ratioValue,
    percent: Math.round(ratioValue * 100),
    cheng: Math.round(ratioValue * 10),
  };
}

// 把一次审核的原始台账算成完整指标快照，数字全部来自传入台账，不写死结论
export function auditSnapshot({ sampled, invalid, categories, automatedChecks, requiredChecks }) {
  const summary = summarizeCategories(categories);
  const coverage = validationCoverage(automatedChecks ?? [], requiredChecks ?? []);
  return {
    sampled: Number(sampled) || 0,
    invalid: Number(invalid) || 0,
    defectRate: defectRate(sampled, invalid),
    categoryTotal: summary.total,
    categories: summary.categories,
    coverage,
    // 分类合计与不合格条数对不上时说明台账有漏记或重复分类
    ledgerBalanced: summary.total === (Number(invalid) || 0),
  };
}
