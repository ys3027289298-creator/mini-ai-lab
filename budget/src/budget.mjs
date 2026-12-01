
// 上下文预算：token 估算、按优先级裁剪、滚动摘要
export function estimate(text, { perChar = 0.5, overhead = 0 } = {}) {
  const n = String(text ?? '').length;
  return Math.ceil(n * perChar) + overhead;
}

export function createBudget({ maxTokens, reserve = 0.1 } = {}) {
  const limit = Math.floor(maxTokens * (1 - reserve));
  return {
    limit,
    // 按优先级保留，超了丢最低优先级的
    fit(blocks) {
      const withCost = blocks.map((b) => ({ ...b, cost: b.cost ?? estimate(b.text) }));
      let total = withCost.reduce((a, b) => a + b.cost, 0);
      const kept = [...withCost];
      while (total > limit && kept.length) {
        let worst = 0;
        for (let i = 1; i < kept.length; i++) {
          const a = kept[i].priority ?? 0, b = kept[worst].priority ?? 0;
          if (a < b || (a === b && kept[i].cost > kept[worst].cost)) worst = i;
        }
        total -= kept[worst].cost;
        kept.splice(worst, 1);
      }
      return { blocks: kept, used: total, dropped: withCost.length - kept.length, over: total > limit };
    },
    // 滚动摘要：老的压成摘要，省的额度由压缩比定出
    roll(messages, { keepRecent = 4, summaryCost = 50 } = {}) {
      if (messages.length <= keepRecent) return { recent: messages, summary: null, saved: 0 };
      const older = messages.slice(0, messages.length - keepRecent);
      const recent = messages.slice(-keepRecent);
      const before = older.reduce((a, m) => a + estimate(m.text), 0);
      return { recent, summary: older.map((m) => m.text.slice(0, 20)).join(' / '), saved: before - summaryCost };
    },
  };
}
