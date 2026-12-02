
// 蒸馏与压缩：温度 softmax、置信度筛选、教师学生一致率
export function softmax(logits, temperature = 1) {
  if (!logits?.length || temperature <= 0) return [];
  const scaled = logits.map((x) => x / temperature);
  const max = Math.max(...scaled);
  const exps = scaled.map((x) => Math.exp(x - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((e) => e / sum);
}

// 置信度：最大概率，低置信样本不宜用来蒸馏
export function confidence(probs) {
  if (!probs?.length) return 0;
  return Math.max(...probs);
}

// 筛选：只保留教师确信的样本，阈值由目标一致率定出
export function filterByConfidence(items, { threshold = 0.9, keyOf = (x) => x.probs } = {}) {
  const kept = items.filter((x) => confidence(keyOf(x)) >= threshold);
  return { kept, dropped: items.length - kept.length, ratio: items.length ? kept.length / items.length : 0 };
}

// 一致率：学生与教师取同一答案的比例
export function agreement(pairs) {
  if (!pairs?.length) return 0;
  const same = pairs.filter((p) => p.student === p.teacher).length;
  return same / pairs.length;
}

// 温度选择：高温让分布更平、学生学到的信息更多，但也更嘈杂
export function pickTemperature(candidates, evaluate) {
  let best = null;
  for (const t of candidates) {
    const s = evaluate(t);
    if (!best || s > best.score) best = { t, score: s };
  }
  return best;
}

// ===== 蒸馏落地的三个结论：一致率阈值、温度、升级路由判据 =====

// 多次采样的共识答案：出现次数最多的那个；并列时取编号/字符串最小者，保证确定性
export function consensusAnswer(samples) {
  if (!samples?.length) return null;
  const counts = new Map();
  for (const s of samples) counts.set(s, (counts.get(s) ?? 0) + 1);
  let best = null;
  let bestN = -1;
  for (const [ans, n] of counts) {
    if (n > bestN || (n === bestN && String(ans) < String(best))) {
      best = ans;
      bestN = n;
    }
  }
  return best;
}

// 一致率：五次采样里与共识答案相同的比例。
// 五次采样时取值落在 0.4、0.6、0.8、1.0（5 个样本分进若干答案，最大计数至少 2）。
export function agreementRate(samples) {
  if (!samples?.length) return 0;
  const c = consensusAnswer(samples);
  return samples.filter((s) => s === c).length / samples.length;
}

// 按一致率筛蒸馏样本：只留「多次采样结论足够一致」的问题。
// threshold 是一致率下限（如 0.8 表示五次里至少四次指向同一答案）。
export function filterByAgreement(items, { threshold = RECOMMENDED_AGREEMENT_THRESHOLD, samplesOf = (x) => x.samples } = {}) {
  const rows = items.map((x) => ({ item: x, agreement: agreementRate(samplesOf(x)) }));
  const kept = rows.filter((r) => r.agreement >= threshold).map((r) => r.item);
  return {
    kept,
    dropped: items.length - kept.length,
    ratio: items.length ? kept.length / items.length : 0,
    agreements: rows.map((r) => r.agreement),
  };
}

// 一致率分层的标签噪声：gold 样本带真值，统计每个一致率档里共识标签答错的比例
export function noiseByAgreement(gold, { samplesOf = (x) => x.samples, goldOf = (x) => x.gold } = {}) {
  const tiers = new Map();
  for (const g of gold) {
    const a = agreementRate(samplesOf(g));
    const label = consensusAnswer(samplesOf(g));
    const cur = tiers.get(a) ?? { agreement: a, n: 0, errors: 0 };
    cur.n += 1;
    if (label !== goldOf(g)) cur.errors += 1;
    tiers.set(a, cur);
  }
  return [...tiers.values()]
    .map((t) => ({ agreement: t.agreement, n: t.n, errors: t.errors, noise: t.n ? t.errors / t.n : 0 }))
    .sort((a, b) => a.agreement - b.agreement);
}

// 阈值由「可接受的标签噪声」反推：在候选阈值里，取让保留集经验噪声不超过 maxNoise 的最低阈值
// （阈值越低保留数据越多；噪声预算是策略输入，例如 0.05 表示标签错误率容忍 5%）。
export function calibrateAgreementThreshold(gold, {
  maxNoise = 0.05,
  candidates = [0.6, 0.8, 1.0],
  samplesOf = (x) => x.samples,
  goldOf = (x) => x.gold,
} = {}) {
  const evaluated = candidates.map((theta) => {
    let n = 0;
    let errors = 0;
    for (const g of gold) {
      if (agreementRate(samplesOf(g)) < theta) continue;
      n += 1;
      if (consensusAnswer(samplesOf(g)) !== goldOf(g)) errors += 1;
    }
    return { threshold: theta, kept: n, noise: n ? errors / n : 1 };
  });
  const acceptable = evaluated.filter((e) => e.kept > 0 && e.noise <= maxNoise)
    .sort((a, b) => a.threshold - b.threshold);
  const chosen = acceptable[0] ?? [...evaluated].sort((a, b) => a.noise - b.noise || a.threshold - b.threshold)[0];
  return { threshold: chosen.threshold, maxNoise, chosen, evaluated, tiers: noiseByAgreement(gold, { samplesOf, goldOf }) };
}

// 升级路由判据：学生置信度（最大类概率）低于阈值就把这一问升级给大模型。
// typeThresholds 给短而难的问题类型更严的门槛（这类题学生容易「自信地错」）。
export function routeDecision({ confidence, type, threshold = RECOMMENDED_ROUTE_CONFIDENCE, typeThresholds = {} }) {
  const cutoff = Object.prototype.hasOwnProperty.call(typeThresholds, type) ? typeThresholds[type] : threshold;
  const escalate = confidence < cutoff;
  return {
    route: escalate ? 'teacher' : 'student',
    confidence,
    threshold: cutoff,
    type: type ?? null,
    reason: escalate
      ? `学生置信度 ${confidence.toFixed(3)} 低于升级判据 ${cutoff.toFixed(2)}，升级大模型`
      : `学生置信度 ${confidence.toFixed(3)} 达到判据 ${cutoff.toFixed(2)}，学生作答`,
  };
}

// 反例基线：只按输入长度路由（超过 maxLength 字走大模型）。
// 难问题往往很短（「为什么」类），这个规则会把短难题错误地留给学生。
export function routeByLength(query, { maxLength = 40 } = {}) {
  const length = [...String(query ?? '')].length;
  return { route: length > maxLength ? 'teacher' : 'student', length, maxLength };
}

// 两种监督方式对照排序：各算一次标签噪声（越低越好）与数据量（越大越好），
// 两个轴分别归一化后按权重合成排序，返回名次与选中项。
export function rankSupervision(sources, { noiseWeight = 0.5, volumeWeight = 0.5 } = {}) {
  const maxNoise = Math.max(...sources.map((s) => s.labelNoise), 1e-9);
  const maxVolume = Math.max(...sources.map((s) => s.volume), 1e-9);
  const scored = sources.map((s) => {
    const noiseScore = 1 - s.labelNoise / maxNoise;
    const volumeScore = s.volume / maxVolume;
    const score = noiseWeight * noiseScore + volumeWeight * volumeScore;
    return { ...s, noiseScore: Number(noiseScore.toFixed(4)), volumeScore: Number(volumeScore.toFixed(4)), score: Number(score.toFixed(4)) };
  }).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return {
    ranking: scored.map((s, i) => ({
      rank: i + 1, id: s.id, score: s.score,
      labelNoise: s.labelNoise, volume: s.volume, unitCost: s.unitCost ?? null,
    })),
    chosen: scored[0]?.id ?? null,
    weights: { noiseWeight, volumeWeight },
  };
}

// 三个结论的工程默认值：由 distill/bench/calibrate.mjs 在固定种子的验证集上标定得到，
// 测试与外部探针可以直接引用，避免散落的魔法数字。
export const RECOMMENDED_AGREEMENT_THRESHOLD = 0.8; // 五次采样至少四次一致
export const RECOMMENDED_TEMPERATURE = 3; // 软标签蒸馏温度（验证集网格最优）
export const RECOMMENDED_ROUTE_CONFIDENCE = 0.7; // 学生 top-1 置信度低于 0.7 升级大模型
