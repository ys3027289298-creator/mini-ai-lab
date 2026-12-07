
// 静音检测：帧音量低于阈值且持续够长才算静音，单帧抖动不算
export function detect(frames, { threshold = 0.1, minMs = 200 } = {}) {
  const out = [];
  let run = null;
  for (const f of frames ?? []) {
    const quiet = (f.volume ?? 0) < threshold;
    if (quiet && !run) run = { start: f.start, end: f.end };
    else if (quiet && run) run.end = f.end;
    else if (!quiet && run) {
      if (run.end - run.start >= minMs) out.push(run);
      run = null;
    }
  }
  if (run && run.end - run.start >= minMs) out.push(run);
  return out;
}

// 切块：固定块长只定目标，真正切点落在目标前最近的静音上，避免把句子切成两半
export function cut(durationMs, silences, { targetMs = 30000, minMs = 10000 } = {}) {
  const out = [];
  let start = 0;
  while (durationMs - start > targetMs) {
    const want = start + targetMs;
    const win = (silences ?? []).filter((s) => s.end > start + minMs && s.start < want);
    const hit = win.sort((a, b) => Math.abs(b.start - want) - Math.abs(a.start - want))[0];
    const end = hit ? hit.start : want;
    out.push({ start, end });
    start = end;
  }
  out.push({ start, end: durationMs });
  return out;
}

// 偏移累加：每块的全局起点必须等于块内零点，拼接时逐块核对累计偏移
export function drift(blocks, { toleranceMs = 0 } = {}) {
  let expected = 0;
  const errors = [];
  for (const b of blocks ?? []) {
    const offset = b.offset ?? 0;
    if (Math.abs(offset - expected) > toleranceMs) {
      errors.push({ index: b.index, expected, actual: offset, gap: offset - expected });
    }
    expected = offset + (b.duration ?? 0);
  }
  return { errors, maxGap: errors.reduce((a, e) => Math.max(a, Math.abs(e.gap)), 0), ok: errors.length === 0 };
}
