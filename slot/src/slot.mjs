
// 槽位填充：必填检查、类型校验、覆盖、缺失追问
export function fill(current, incoming, { overwrite = true } = {}) {
  const out = { ...current };
  const filled = [];
  for (const [k, v] of Object.entries(incoming)) {
    if (v === undefined || v === null) continue;
    // 已有值的不要被空字符串覆盖，那是模型没听清
    if (!overwrite && out[k] !== undefined) continue;
    if (v === '' && out[k] !== undefined) continue;
    out[k] = v;
    filled.push(k);
  }
  return { slots: out, filled };
}

// 校验：类型不对的要指出而不是静默丢弃
export function validate(slots, schema) {
  const errors = [];
  for (const [k, spec] of Object.entries(schema)) {
    const v = slots[k];
    if (v === undefined) {
      if (spec.required) errors.push({ slot: k, reason: 'missing' });
      continue;
    }
    if (spec.type === 'number' && typeof v !== 'number') errors.push({ slot: k, reason: 'type' });
    if (spec.pattern && !spec.pattern.test(String(v))) errors.push({ slot: k, reason: 'pattern' });
    if (spec.enum && !spec.enum.includes(v)) errors.push({ slot: k, reason: 'enum' });
  }
  return { ok: errors.length === 0, errors };
}

// 追问：一次只问一个，问最关键的（必填且缺失的第一项）
export function ask(schema, slots) {
  for (const [k, spec] of Object.entries(schema)) {
    if (spec.required && slots[k] === undefined) return { slot: k, question: spec.question ?? `请提供${k}` };
  }
  return null;
}

// 归一化：日期、金额这类要统一格式，否则下游要处理各种写法
export function normalize(slots, rules = {}) {
  const out = { ...slots };
  for (const [k, fn] of Object.entries(rules)) if (out[k] !== undefined) out[k] = fn(out[k]);
  return out;
}
