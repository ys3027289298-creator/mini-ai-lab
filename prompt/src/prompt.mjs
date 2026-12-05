
// 提示词：模板占位、上下文预算裁剪、系统提示拼装
export function render(template, vars) {
  return String(template).replace(/\{\{(\w+)\}\}/g, (m, k) => {
    const v = vars?.[k];
    return v === undefined || v === null ? m : String(v);
  });
}

// 未填充的占位符要在上线前发现
export function unfilled(template) {
  return [...String(template).matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]);
}

// 上下文预算：超出上限时按优先级丢最长的块
export function fitBudget(blocks, { maxTokens, estimate = (t) => Math.ceil(t.length / 4) } = {}) {
  const withCost = blocks.map((b) => ({ ...b, cost: estimate(b.text ?? '') }));
  let total = withCost.reduce((a, b) => a + b.cost, 0);
  const kept = [...withCost];
  while (total > maxTokens && kept.length) {
    let worst = 0;
    for (let i = 1; i < kept.length; i++) {
      const a = kept[i].priority ?? 0, b = kept[worst].priority ?? 0;
      if (a < b || (a === b && kept[i].cost > kept[worst].cost)) worst = i;
    }
    total -= kept[worst].cost;
    kept.splice(worst, 1);
  }
  return { blocks: kept, used: total, dropped: withCost.length - kept.length };
}

export function compose(system, blocks) {
  const parts = [];
  if (system) parts.push({ role: 'system', content: system });
  for (const b of blocks) parts.push({ role: b.role ?? 'user', content: b.text });
  return parts;
}
