
// 唤醒隐私：误唤醒率、两层判断、上传窗口、授权、删除、模型独立更新

// 误唤醒率 = 误唤醒次数 / 总唤醒次数；总次数为 0 时率按 0 算
export function falseWakeRate(falseWakes, totalWakes) {
  if (totalWakes <= 0) return 0;
  return falseWakes / totalWakes;
}

// 率的上限由用户对隐私的敏感程度定：越敏感，容忍的误唤醒越少
export function rateCeiling(sensitivity = 'medium') {
  return { low: 0.05, medium: 0.02, high: 0.005 }[sensitivity] ?? 0.02;
}

export function rateOk(falseWakes, totalWakes, sensitivity) {
  return falseWakeRate(falseWakes, totalWakes) <= rateCeiling(sensitivity);
}

// 两层判断：本地粗筛不过就直接丢，什么都不上传；
// 过了本地也只上传特征给云端确认，确认通过才上传窗口内音频
export function nextUpload({ localPass, cloudConfirmed }) {
  if (!localPass) return 'none';
  if (!cloudConfirmed) return 'features';
  return 'windowed-audio';
}

// 上传窗口由唤醒词时长定：唤醒词前后各留固定余量，窗口外的一律不传
export function uploadWindow(wakeStartMs, wakeWordMs, { preMs = 500, postMs = 500 } = {}) {
  return { start: Math.max(0, wakeStartMs - preMs), end: wakeStartMs + wakeWordMs + postMs };
}

// 裁剪：只保留落在窗口内的段，窗口外的私人对话不能上传
export function clipToWindow(segments, window) {
  return segments.filter((s) => s.start >= window.start && s.end <= window.end);
}

// 授权要单独、明示：写清存多久、用来做什么，且不能藏在隐私政策里
export function validConsent(c) {
  return Boolean(
    c && c.explicit === true && c.separateFromPolicy === true
    && Number.isFinite(c.retentionDays) && c.retentionDays > 0
    && typeof c.purpose === 'string' && c.purpose.length > 0
  );
}

// 拒绝授权的用户仍能用基础功能，只是数据不进入模型迭代
export function availableFeatures(consent) {
  const basic = ['wake', 'asr'];
  return validConsent(consent) ? [...basic, 'model-improvement'] : basic;
}

// 删除按用户标识走：元数据里没带用户标识的音频删不掉，先挑出来
export function deletable(files, userId) {
  return files.filter((f) => f.meta && f.meta.userId === userId);
}

// 删除结果要可验证：返回删掉的文件数和剩下的文件
export function deleteByUser(files, userId) {
  const gone = deletable(files, userId);
  const remaining = files.filter((f) => !gone.includes(f));
  return { deleted: gone.length, remaining };
}

// 模型独立发版：包体积由模型大小定，不必等应用发版周期
export function updatePackage(modelBytes, { overheadBytes = 4096 } = {}) {
  return { sizeBytes: modelBytes + overheadBytes };
}

// 回滚触发条件：更新后误唤醒率上升就回滚到旧模型
export function shouldRollback(rateBefore, rateAfter) {
  return rateAfter > rateBefore;
}

// 两条路对照：本地全量识别 vs 云端辅助。
// 各算一次隐私暴露（离开设备的数据量）与识别准确率，准确率达标的里面挑暴露最小的
export function pickArchitecture(candidates, { minAccuracy = 0 } = {}) {
  const ok = candidates.filter((c) => c.accuracy >= minAccuracy);
  if (ok.length === 0) return null;
  return ok.sort((a, b) => a.exposure - b.exposure || b.accuracy - a.accuracy)[0];
}
