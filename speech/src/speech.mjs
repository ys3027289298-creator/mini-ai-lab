
// 语音识别：分段、时间戳对齐、静音裁剪、结果合并
export function segment(audioMs, { maxMs = 30000, overlapMs = 200 } = {}) {
  const out = [];
  let t = 0;
  while (t < audioMs) {
    out.push({ start: t, end: Math.min(t + maxMs, audioMs) });
    if (t + maxMs >= audioMs) break;
    t += maxMs - overlapMs;
  }
  return out;
}

// 对齐：分段识别的时间戳是段内相对时间，要加上段起点
export function align(segResult, segStart) {
  return segResult.map((w) => ({ ...w, start: w.start + segStart, end: w.end + segStart }));
}

// 合并：两段交叠处的词会重复，按时间重合度去重
export function mergeResults(parts, { overlapTolerance = 100 } = {}) {
  const out = [];
  for (const p of parts) {
    for (const w of p) {
      const dup = out.some((x) => Math.abs(x.start - w.start) < overlapTolerance && x.text === w.text);
      if (!dup) out.push(w);
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

// 时长限制：太长的音频要拒绝，而不是悄悄截断
export function checkDuration(ms, { maxMs = 3600000 } = {}) {
  return { ok: ms <= maxMs, tooLong: ms > maxMs, ms };
}
