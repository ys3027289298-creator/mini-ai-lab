
// 数学推理：算式抽取、单位归一、精度、结果校验
export function extractExpr(text) {
  const m = /(\d+(?:\.\d+)?)\s*([+\-*/×÷])\s*(\d+(?:\.\d+)?)/.exec(String(text ?? ''));
  if (!m) return null;
  const op = { '×': '*', '÷': '/', '+': '+', '-': '-', '*': '*', '/': '/' }[m[2]];
  return { a: parseFloat(m[1]), op, b: parseFloat(m[3]) };
}

export function evaluate(expr, { precision = 6 } = {}) {
  if (!expr) return { ok: false, reason: 'no_expr' };
  if (expr.op === '/' && expr.b === 0) return { ok: false, reason: 'div_zero' };
  const raw = expr.op === '+' ? expr.a + expr.b
    : expr.op === '-' ? expr.a - expr.b
    : expr.op === '*' ? expr.a * expr.b
    : expr.a / expr.b;
  return { ok: true, value: Number(raw.toFixed(precision)), raw };
}

// 单位：换算前要先统一单位，否则 1 米加 1 厘米会算成 2
export function toBase(value, unit) {
  const table = { m: 1, cm: 0.01, mm: 0.001, km: 1000 };
  if (table[unit] === undefined) return { ok: false, reason: 'unknown_unit' };
  return { ok: true, meters: value * table[unit] };
}

// 校验：把用户给的答案和算出来的比，允许浮点误差
export function check(answer, expected, { tolerance = 1e-6 } = {}) {
  const d = Math.abs(Number(answer) - Number(expected));
  return { ok: d <= tolerance, diff: d };
}
