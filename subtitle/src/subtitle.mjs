
// 时间轴渲染：播放器按当前时间取该显示的字幕，二分查找，整份数组只按 start 排序
export function render(items, nowMs) {
  const list = [...(items ?? [])].sort((a, b) => a.start - b.start);
  let lo = 0, hi = list.length - 1, hit = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].start <= nowMs) { hit = list[mid]; lo = mid + 1; }
    else hi = mid - 1;
  }
  return hit && hit.end > nowMs ? hit : null;
}

// 校验：时间单调不减、区间合法，任何倒挂都会让字幕越走越乱
export function validate(items) {
  const list = items ?? [];
  const bad = [];
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    if (it.end < it.start) bad.push({ index: i, reason: 'end_before_start' });
    if (i > 0 && it.start < list[i - 1].start) bad.push({ index: i, reason: 'non_monotonic' });
  }
  return { ok: bad.length === 0, bad };
}

// 误差：抽对齐点计算字幕时间与音频参考时间的偏差，相对误差要压在阈值内
export function error(points, { ratioLimit = 0.2 } = {}) {
  const rows = (points ?? []).map((p) => {
    const diff = Math.abs(p.subtitleMs - p.audioMs);
    return { ...p, diff, ratio: p.audioMs ? diff / p.audioMs : 0 };
  });
  const maxRatio = rows.reduce((a, r) => Math.max(a, r.ratio), 0);
  return { rows, maxRatio, ok: maxRatio <= ratioLimit };
}

// 一致性：同一段音频跑两次要给出同样的时间轴，逐项比较 start/end 与文本
export function consistent(a, b) {
  const x = a ?? [], y = b ?? [];
  if (x.length !== y.length) return { ok: false, reason: 'length_mismatch' };
  const diff = [];
  for (let i = 0; i < x.length; i++) {
    if (x[i].start !== y[i].start || x[i].end !== y[i].end || x[i].text !== y[i].text) diff.push(i);
  }
  return { ok: diff.length === 0, diff };
}

// 方案选型：流式与整段两条路各算延迟与准确率，按指标加权挑一条
export function choose(options, { latencyWeight = 0.5, accuracyWeight = 0.5 } = {}) {
  const scored = (options ?? []).map((o) => ({
    ...o,
    score: latencyWeight * (1 - o.latencyNorm) + accuracyWeight * o.accuracyNorm,
  }));
  scored.sort((a, b) => b.score - a.score);
  return { best: scored[0]?.name ?? null, ranked: scored };
}
