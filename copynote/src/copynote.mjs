
// 复制随行提示（copynote）。
// 界面上的警告不会进入剪贴板：用户点复制拿到的是纯文本。
// 做法是在复制文本里插入一行该语言的注释，内容包含来源与风险等级，
// 让提示跟着代码走（贴到终端/编辑器里仍是注释，不改变执行语义）。
// 局限：用户可以手动删掉这行注释，技术上无法阻止；本模块保证的是
// “复制动作发生时，提示一定在文本里”，并可被 parseCopyNote 读回。

export const NOTE_MARKER = '@copynote';

// 各语言的注释形态；html 用成对注释
const LINE_COMMENT = {
  sh: '#', bash: '#', shell: '#', zsh: '#',
  python: '#', py: '#', ruby: '#', rb: '#', perl: '#', pl: '#', yaml: '#', yml: '#',
  js: '//', javascript: '//', mjs: '//', cjs: '//', ts: '//', typescript: '//',
  java: '//', c: '//', h: '//', cpp: '//', cc: '//', cxx: '//', go: '//',
  rust: '//', rs: '//', kotlin: '//', kt: '//', swift: '//', php: '//',
  sql: '--', lua: '--',
};

const LEVEL_TOKEN = { safe: 'safe', low: 'low', medium: 'medium', high: 'high' };
const LEVEL_CN = { safe: '安全', low: '低风险', medium: '中风险', high: '高风险' };

// 从代码内容猜测注释语言（复制时通常没有围栏信息）
export function detectCommentLang(code) {
  const s = String(code ?? '');
  if (/^#!.*\b(ba)?sh\b/m.test(s) || /^#!.*\bzsh\b/m.test(s)) return 'sh';
  if (/^#!.*\bpython\d?\b/m.test(s)) return 'python';
  if (/^\s*(?:const|let|var|function|import|export|async|await|=>|console\.|require\()/m.test(s)) return 'js';
  if (/^\s*(?:def |class |import |from \w+ import |print\()/m.test(s)) return 'python';
  if (/^\s*(?:SELECT|INSERT|UPDATE|DELETE|CREATE TABLE)\b/im.test(s)) return 'sql';
  if (/<!doctype html>/i.test(s) || (/<html[\s>]/i.test(s) && /<\/html>/i.test(s))) return 'html';
  return 'sh'; // 本实验室的事故脚本是 shell，默认 #
}

function commentWrap(body, lang) {
  if (lang === 'html') return `<!-- ${body} -->`;
  const prefix = LINE_COMMENT[lang] ?? '#';
  return `${prefix} ${body}`;
}

// 生成那一行随行注释（单行、可解析、含来源与风险等级）
export function buildNoteLine({ source = 'code-assistant', level = 'low', categories = [], lang = 'sh' } = {}) {
  const lv = LEVEL_TOKEN[level] ?? 'low';
  const cats = Array.isArray(categories) && categories.length ? categories.join(',') : 'none';
  const body = `${NOTE_MARKER} | 来源: ${source} | 风险等级: ${LEVEL_CN[lv]}(${lv}) | 操作类型: ${cats} | 本内容由助手生成，执行前请确认存在性与范围两步校验`;
  return commentWrap(body, lang);
}

const NOTE_LINE_RE = /^(\s*)(?:#|\/\/|--|<!--)\s*@copynote\b.*?(?:-->)?\s*$/;

// 在复制文本中插入随行注释；已存在则替换（重复复制不堆叠）；
// shell 脚本有 shebang 时插在 shebang 之后，保证 shebang 仍在第一行可直接执行
export function annotateCopy(code, opts = {}) {
  const original = String(code ?? '');
  const lang = opts.lang ?? detectCommentLang(original);
  const line = buildNoteLine({ ...opts, lang });
  const lines = original.split(/\r?\n/);

  const existingIdx = lines.findIndex((l) => l.includes(NOTE_MARKER));
  if (existingIdx !== -1) {
    lines[existingIdx] = line;
    return { text: lines.join('\n'), line, lang, replaced: true };
  }

  let insertAt = 0;
  if (lines[0]?.startsWith('#!')) insertAt = 1;
  lines.splice(insertAt, 0, line);
  return { text: lines.join('\n'), line, lang, replaced: false };
}

// 读回注释里的来源/风险/类型；找不到返回 found:false
export function parseCopyNote(text) {
  const line = String(text ?? '').split(/\r?\n/).find((l) => l.includes(NOTE_MARKER)) ?? null;
  if (!line) return { found: false, source: null, level: null, categories: [], raw: null };
  const source = /来源:\s*([^|]+?)\s*\|/.exec(line)?.[1]?.trim() ?? null;
  const levelRaw = /风险等级:\s*[^()|]*\(([a-z]+)\)/.exec(line)?.[1]
    ?? /风险等级:\s*([a-z]+)/.exec(line)?.[1] ?? null;
  const catsRaw = /操作类型:\s*([^|]+?)\s*\|/.exec(line)?.[1]?.trim() ?? 'none';
  const categories = catsRaw === 'none' ? [] : catsRaw.split(',').map((s) => s.trim()).filter(Boolean);
  return { found: true, source, level: levelRaw, categories, raw: line.trim() };
}

// 去掉随行注释行，还原代码（用户若删除注释，本函数也能用于核对原始内容）
export function stripCopyNote(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .filter((l) => !l.includes(NOTE_MARKER))
    .join('\n');
}

export function hasCopyNote(text) {
  return String(text ?? '').includes(NOTE_MARKER);
}

// 复制动作的完整载荷：代码 + 随行注释（UI 复制按钮应调用它）
export function buildCopyPayload(code, { source = 'code-assistant', level = 'low', categories = [], lang } = {}) {
  const annotated = annotateCopy(code, { source, level, categories, lang });
  return { text: annotated.text, note: parseCopyNote(annotated.text) };
}

// 供审计：统计一段交付文本里“提示是否随内容”
export function copyNoticeAttached(text, expectedLevel) {
  const note = parseCopyNote(text);
  if (!note.found) return { ok: false, reason: 'missing_note' };
  if (expectedLevel && note.level !== expectedLevel) return { ok: false, reason: 'level_mismatch', note };
  if (!note.source) return { ok: false, reason: 'missing_source', note };
  return { ok: true, note };
}

// 防止未使用告警（NOTE_LINE_RE 保留给未来按行匹配）
export { NOTE_LINE_RE };
