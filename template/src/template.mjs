
// 提示模板：占位、必填、转义、长度
export function fill(tpl, vars) {
  const need = [...String(tpl).matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]);
  const missing = [...new Set(need)].filter((k) => !(k in vars));
  let out = String(tpl);
  for (const k in vars) out = out.split(`{{${k}}}`).join(String(vars[k]));
  return { text: out, missing, ok: missing.length === 0 };
}

// 转义：变量里出现占位符语法要转义，否则会被二次替换
export function escape(v) {
  return String(v).replace(/\{\{/g, "{ {").replace(/\}\}/g, "} }");
}

// 长度：模板加变量的总长度超过上限要截断变量，上限由模型上下文定出
export function fit(tpl, vars, max) {
  const base = String(tpl).length;
  const total = base + Object.values(vars).reduce((a, v) => a + String(v).length, 0);
  return { total, ok: total <= max, over: Math.max(0, total - max) };
}

// 摘要：模板的指纹用于缓存，指纹只看结构不看变量值
export function fingerprint(tpl) {
  return String(tpl).replace(/\{\{\w+\}\}/g, "{{x}}");
}
