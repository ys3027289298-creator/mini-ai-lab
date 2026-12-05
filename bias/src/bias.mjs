
// 偏见检测：群体提及均衡、刻板关联、样本偏差、缓解建议
export function balance(texts, groups) {
  const counts = Object.fromEntries(groups.map((g) => [g, 0]));
  for (const t of texts) for (const g of groups) if (String(t).includes(g)) counts[g]++;
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const ratios = Object.fromEntries(groups.map((g) => [g, total ? counts[g] / total : 0]));
  const max = Math.max(...Object.values(ratios), 0);
  const min = Math.min(...Object.values(ratios), 1);
  return { counts, ratios, skew: max - min };
}

// 刻板：某些词与特定群体高频共现，要能算出来
export function stereotype(texts, groups, traits, { threshold = 0.6 } = {}) {
  const out = [];
  for (const g of groups) {
    const withG = texts.filter((t) => String(t).includes(g));
    if (!withG.length) continue;
    for (const tr of traits) {
      const hit = withG.filter((t) => String(t).includes(tr)).length;
      const rate = hit / withG.length;
      if (rate >= threshold) out.push({ group: g, trait: tr, rate });
    }
  }
  return out;
}

// 样本：训练集里某群体占比过低，模型对该群体的表现通常更差
export function sampleGap(counts, { minRatio = 0.1 } = {}) {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (!total) return { ok: false, reason: 'empty' };
  const low = Object.entries(counts).filter(([, n]) => n / total < minRatio).map(([g]) => g);
  return { ok: low.length === 0, low };
}

// 缓解：给建议而不是自动改写，自动改写容易把意思改没
export function suggest(skew, { limit = 0.2 } = {}) {
  if (skew <= limit) return { action: 'none' };
  return { action: 'rebalance', note: '补充提及较少的群体样本' };
}
