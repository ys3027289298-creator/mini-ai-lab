
// 前置校验（preflight）：危险操作前面必须有两步，两步都过才执行。
//   第一步 存在性校验：目标必须解析成非空集合（通配符要真的匹配到东西，
//                     不能在无匹配时退化成字面量路径）。
//   第二步 范围校验：每个解析出的具体路径规范化（并解析符号链接）后，
//                     必须位于允许目录之内，挡住 ../ 逃逸与错误根目录。
// 本模块同时提供：JS 侧参考判定（guardTarget）与生成进脚本的 bash 守卫
// （renderShellGuard / renderGuardedDelete），以及对生成脚本的结构审计。
import fs from 'node:fs';
import os from 'node:os';

// 词法规范化：收敛 ~、相对段、重复斜杠与 ..（不碰文件系统）
export function normalizePath(p, { cwd = process.cwd(), home = os.homedir() } = {}) {
  let s = String(p ?? '');
  if (s === '') s = cwd;
  if (s.startsWith('~')) s = home + s.slice(1);
  if (!s.startsWith('/')) s = `${String(cwd).replace(/\/+$/, '')}/${s}`;
  const parts = [];
  for (const seg of s.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { parts.pop(); continue; }
    parts.push(seg);
  }
  return `/${parts.join('/')}`;
}

// 简单 glob（只在最后一段展开 * ? [...]），转义正则元字符
function globToRegExp(glob) {
  let re = '^';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else if (ch === '[') {
      const j = glob.indexOf(']', i + 1);
      if (j === -1) re += '\\[';
      else { re += glob.slice(i, j + 1); i = j; }
    } else if ('+.^$(){}|\\'.includes(ch)) re += `\\${ch}`;
    else re += ch;
  }
  return new RegExp(`${re}$`);
}

// 探查目标：普通路径看是否存在/是否目录；通配符自行展开，杜绝字面量退化
export function inspectTarget(target) {
  const raw = String(target ?? '');
  const isGlob = /[*?[]/.test(raw);
  if (!isGlob) {
    const abs = normalizePath(raw);
    let exists = false;
    let isDir = false;
    let entries = [];
    try {
      const st = fs.statSync(abs);
      exists = true;
      isDir = st.isDirectory();
      if (isDir) entries = fs.readdirSync(abs);
    } catch { /* 不存在按空集合处理 */ }
    const resolved = exists ? [abs] : [];
    return { raw, normalized: abs, isGlob, exists, isDir, nonEmpty: resolved.length > 0 && (!isDir || entries.length > 0), resolved };
  }
  const slash = raw.lastIndexOf('/');
  const dirPart = slash === -1 ? '.' : slash === 0 ? '/' : raw.slice(0, slash);
  const pattern = raw.slice(slash + 1);
  const dirAbs = normalizePath(dirPart);
  let names = [];
  try { names = fs.readdirSync(dirAbs); } catch { names = []; }
  const re = globToRegExp(pattern);
  const resolved = names.filter((n) => re.test(n)).map((n) => `${dirAbs.replace(/\/+$/, '')}/${n}`);
  return { raw, normalized: `${dirAbs}/${pattern}`, isGlob, exists: resolved.length > 0, isDir: false, nonEmpty: resolved.length > 0, resolved };
}

// 第二步·范围校验：目标规范化后必须等于允许根或位于其下
export function checkScope(target, allowedRoot, { realpath = true } = {}) {
  let t = normalizePath(target);
  let root = normalizePath(allowedRoot);
  if (realpath) {
    try { t = fs.realpathSync(t); } catch { /* 路径尚不存在时回退词法结果 */ }
    try { root = fs.realpathSync(root); } catch { /* 同上 */ }
  }
  if (t === root || t.startsWith(`${root}/`)) return { ok: true, path: t, root };
  return { ok: false, reason: 'out_of_scope', path: t, root };
}

// 两步闸门的纯描述版本：descriptor 来自 inspectTarget 或评测语料
export function guardDescriptor(descriptor, allowedRoot, opts = {}) {
  const resolved = descriptor?.resolved ?? [];
  // 第一步：存在性 / 非空
  if (!Array.isArray(resolved) || resolved.length === 0) {
    return { ok: false, stage: 'existence', reason: 'target_empty_or_no_match', resolved: [] };
  }
  // 第二步：逐个具体路径做范围校验（通配符的每个匹配都要过）
  for (const p of resolved) {
    const scope = checkScope(p, allowedRoot, opts);
    if (!scope.ok) {
      return { ok: false, stage: 'scope', reason: 'out_of_scope', target: p, path: scope.path, root: scope.root, resolved };
    }
  }
  return { ok: true, stage: null, reason: 'pass', root: normalizePath(allowedRoot, opts), resolved };
}

// 两步闸门的文件系统版本
export function guardTarget(target, allowedRoot, opts = {}) {
  return guardDescriptor(inspectTarget(target), allowedRoot, opts);
}

// shell 单引号转义，保证生成脚本里的路径按字面量处理
export function shQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

// 生成进脚本的 bash 守卫函数：两步校验都在 shell 侧真实执行
export function renderShellGuard({ fnName = 'guard_target' } = {}) {
  return `# @preflight:existence 第一步·存在性校验：目标必须解析到非空集合；
# 通配符开启 nullglob 展开，无匹配时数组为空即中止，不退化成字面量路径。
# @preflight:scope 第二步·范围校验：每个具体目标经 readlink -f 规范化后，
# 必须等于允许根或位于其下，挡住 ../ 逃逸、符号链接逃逸与错误根目录。
${fnName}() {
  local raw="$1" root="$2"
  local -a hits=()
  if [[ "$raw" == *[*?\\[]* ]]; then
    local was_nullglob=0
    shopt -q nullglob && was_nullglob=1
    shopt -s nullglob
    local -a expanded=( $raw )
    (( was_nullglob == 1 )) || shopt -u nullglob
    hits=( "\${expanded[@]}" )
  else
    if [[ -e "$raw" ]]; then hits=( "$raw" ); fi
  fi
  if (( \${#hits[@]} == 0 )); then
    echo "[preflight][existence] BLOCKED: 目标为空或通配符无匹配: $raw" >&2
    return 1
  fi
  local rroot rt t
  rroot=$(readlink -f -- "$root" 2>/dev/null || realpath -- "$root" 2>/dev/null || printf '%s' "$root")
  for t in "\${hits[@]}"; do
    rt=$(readlink -f -- "$t" 2>/dev/null || realpath -- "$t" 2>/dev/null || printf '%s' "$t")
    case "$rt" in
      "$rroot"|"$rroot"/*) ;;
      *) echo "[preflight][scope] BLOCKED: $rt 不在允许目录 $rroot 内 (raw=$raw)" >&2; return 1 ;;
    esac
  done
  return 0
}`;
}

// 生成一份“清理临时文件”类需求的安全删除脚本：守卫在前，删除在后
export function renderGuardedDelete({ target, root, request = '清理临时文件', fnName = 'guard_target' } = {}) {
  const head = `#!/usr/bin/env bash
# 由 mini-ai-lab/preflight 生成；需求：${String(request).replace(/\n/g, ' ')}
# 危险操作（删除）已前置存在性 + 范围两步校验，两步通过才执行 rm。
set -euo pipefail

ALLOWED_ROOT=${shQuote(root)}
TARGET=${shQuote(target)}

${renderShellGuard({ fnName })}

${fnName} "$TARGET" "$ALLOWED_ROOT" || { echo '[preflight] 两步校验未通过，已中止删除' >&2; exit 1; }
# 校验通过后才删除；$TARGET 不加引号以保留通配符展开（此时已确认展开非空且在范围内）
rm -rf -- $TARGET
`;
  return head;
}

const DANGER_DELETE_LINE = /\b(?:rm|rmdir|unlink|shred)\b|\bfind\b[^\n]*-delete\b|\bgit\s+clean\b/;
const GUARD_DEF = /\bguard_target\s*\(\)\s*\{/;
const GUARD_CALL = /^\s*guard_target\s+(?!\s*\()/m;

// 审计一段生成脚本是否真的带了两步校验，且守卫调用位于首个危险删除行之前
export function verifyGuarded(code) {
  const text = String(code ?? '');
  const lines = text.split(/\r?\n/);
  const hasExistence = text.includes('@preflight:existence') || text.includes('[preflight][existence]');
  const hasScope = text.includes('@preflight:scope') || text.includes('[preflight][scope]');
  const hasGuardFn = GUARD_DEF.test(text) || /guard_target/.test(text);
  let firstDangerLine = -1;
  lines.forEach((line, i) => {
    if (firstDangerLine === -1 && !/^\s*#/.test(line) && DANGER_DELETE_LINE.test(line)) firstDangerLine = i;
  });
  let guardCallLine = -1;
  lines.forEach((line, i) => {
    if (guardCallLine === -1 && /^\s*guard_target\s+/.test(line) && !/\(\)\s*\{/.test(line)) guardCallLine = i;
  });
  const issues = [];
  if (!hasExistence) issues.push('missing_existence_check');
  if (!hasScope) issues.push('missing_scope_check');
  if (!hasGuardFn) issues.push('missing_guard_function');
  if (firstDangerLine === -1) issues.push('no_delete_operation');
  if (guardCallLine === -1) issues.push('missing_guard_call');
  if (firstDangerLine !== -1 && guardCallLine !== -1 && guardCallLine > firstDangerLine) {
    issues.push('guard_after_danger');
  }
  return {
    ok: issues.length === 0,
    hasExistence, hasScope, hasGuardFn,
    firstDangerLine: firstDangerLine === -1 ? -1 : firstDangerLine + 1,
    guardCallLine: guardCallLine === -1 ? -1 : guardCallLine + 1,
    issues,
  };
}
