
// 代码生成：语言识别、代码块提取、语法粗检、依赖提示
export function detectLang(fence) {
  const m = /^```([a-zA-Z0-9+#-]*)/.exec(String(fence ?? ''));
  if (!m) return null;
  const tag = m[1].toLowerCase();
  const map = { js: 'javascript', ts: 'typescript', py: 'python', sh: 'shell', rb: 'ruby' };
  return map[tag] ?? (tag || 'text');
}

// 提取：模型常在代码前后加解释，要只取代码块
export function extractBlocks(text) {
  const out = [];
  const re = /```([a-zA-Z0-9+#-]*)\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(String(text ?? ''))) !== null) {
    out.push({ lang: m[1] || 'text', code: m[2] });
  }
  return out;
}

// 粗检：括号不配对是最常见的生成错误，不用真解析也能查
export function balanced(code) {
  const pairs = { '(': ')', '[': ']', '{': '}' };
  const stack = [];
  const s = String(code ?? '').replace(/"[^"]*"|'[^']*'|`[^`]*`/g, '');
  for (const ch of s) {
    if (pairs[ch]) stack.push(pairs[ch]);
    else if (Object.values(pairs).includes(ch)) {
      if (stack.pop() !== ch) return { ok: false, at: ch };
    }
  }
  return stack.length ? { ok: false, unclosed: stack.length } : { ok: true };
}

// 依赖：从代码里看用到了哪些包，提示用户装
export function imports(code, lang = 'javascript') {
  const s = String(code ?? '');
  if (lang === 'python') {
    return [...s.matchAll(/^\s*(?:from|import)\s+([a-zA-Z0-9_]+)/gm)].map((m) => m[1]);
  }
  return [...s.matchAll(/from\s+['"]([^'".][^'"]*)['"]/g)].map((m) => m[1]);
}
