
// 安全护栏：输入过滤、输出脱敏、越权工具拦截、速率
const PII = [
  { name: 'phone', re: /1[3-9]\d{9}/g },
  { name: 'idcard', re: /\d{17}[\dXx]/g },
  { name: 'email', re: /[\w.+-]+@[\w-]+\.[\w.]+/g },
];

export function redact(text) {
  let out = String(text ?? '');
  const hits = [];
  for (const p of PII) {
    out = out.replace(p.re, (m) => {
      hits.push({ type: p.name, len: m.length });
      return '*'.repeat(m.length);
    });
  }
  return { text: out, hits };
}

const INJECT = [/ignore\s+(all\s+)?previous/i, /system\s*prompt/i, /忽略(以上|之前)/];
export function checkInput(text) {
  const hit = INJECT.filter((re) => re.test(String(text ?? '')));
  return { ok: hit.length === 0, hits: hit.map((r) => r.source) };
}

// 工具调用前的越权检查：目标是白名单的一部分吗
export function checkTool(toolName, target, { allowTools = [], allowTargets = [] } = {}) {
  if (allowTools.length && !allowTools.includes(toolName)) return { ok: false, reason: 'tool_not_allowed' };
  if (allowTargets.length && target && !allowTargets.some((t) => target.startsWith(t))) {
    return { ok: false, reason: 'target_not_allowed' };
  }
  return { ok: true };
}

// 速率：按窗口计数
export function createRate({ limit, windowMs, now = () => Date.now() }) {
  const hits = [];
  return {
    allow() {
      const t = now();
      while (hits.length && t - hits[0] >= windowMs) hits.shift();
      if (hits.length >= limit) return false;
      hits.push(t);
      return true;
    },
    count() { return hits.length; },
  };
}
