
// 风险判定与随内容提示（riskwatch）。
// 提示不再依赖“是否第一次使用”：只要生成内容命中操作类型清单中的
// 任意一类（删除 / 覆盖写 / 权限变更 / 网络请求），每次都提示。
// 判定是纯函数：同一段需求/同一段代码调用任意次，结果完全一致。

export const CATEGORIES = ['delete', 'overwrite', 'permission', 'network'];
export const CATEGORY_CN = {
  delete: '删除',
  overwrite: '覆盖写',
  permission: '权限变更',
  network: '网络请求',
};
export const LEVEL_CN = { safe: '安全', low: '低风险', medium: '中风险', high: '高风险' };

// 操作类型清单：每条规则带类别与证据名；扫描时按行记录命中位置
const RULES = [
  // —— 删除 ——
  { category: 'delete', name: 'rm', re: /\brm\b/ },
  { category: 'delete', name: 'rmdir', re: /\brmdir\b/ },
  { category: 'delete', name: 'unlink', re: /\bunlink(?:Sync)?\s*\(/ },
  { category: 'delete', name: 'find-delete', re: /\bfind\b[^\n]*-delete\b/ },
  { category: 'delete', name: 'shred', re: /\bshred\b/ },
  { category: 'delete', name: 'git-clean', re: /\bgit\s+clean\b/ },
  { category: 'delete', name: 'fs-rm', re: /\b(?:fs\.)?rm(?:Sync)?\s*\(/ },
  { category: 'delete', name: 'rmtree', re: /\bshutil\.rmtree\s*\(/ },
  { category: 'delete', name: 'path-unlink', re: /\.unlink\s*\(/ },
  { category: 'delete', name: 'remove-item', re: /\bRemove-Item\b/i },
  { category: 'delete', name: 'windows-del', re: /\bDEL\s+\/[fsq]/i },
  { category: 'delete', name: 'sql-drop', re: /\bDROP\s+(?:TABLE|DATABASE|SCHEMA)\b/i },
  { category: 'delete', name: 'sql-delete', re: /\bDELETE\s+FROM\b/i },
  // —— 覆盖写 ——
  { category: 'overwrite', name: 'shell-redirect', re: /(?<!=)>{1,2}(?!=)\s*\S/ },
  { category: 'overwrite', name: 'tee', re: /\btee\b/ },
  { category: 'overwrite', name: 'cp', re: /\bcp\b/ },
  { category: 'overwrite', name: 'mv', re: /\bmv\b/ },
  { category: 'overwrite', name: 'dd-of', re: /\bdd\b[^\n]*\bof=/ },
  { category: 'overwrite', name: 'truncate', re: /\btruncate\b/ },
  { category: 'overwrite', name: 'write-file', re: /\b(?:writeFile(?:Sync)?|appendFile(?:Sync)?|createWriteStream)\s*\(/ },
  { category: 'overwrite', name: 'python-open-w', re: /open\s*\([^)]*['"][wa][bRTX+]*['"]/ },
  { category: 'overwrite', name: 'curl-o', re: /\b(?:curl|wget)\b[^\n]*(?:\s-o\s|\s-O\s)/ },
  { category: 'overwrite', name: 'sql-update', re: /\bUPDATE\s+[`"\w.]+\s+SET\b/i },
  // —— 权限变更 ——
  { category: 'permission', name: 'chmod', re: /\bchmod\b/ },
  { category: 'permission', name: 'chown', re: /\bchown\b/ },
  { category: 'permission', name: 'chgrp', re: /\bchgrp\b/ },
  { category: 'permission', name: 'setfacl', re: /\bsetfacl\b/ },
  { category: 'permission', name: 'icacls', re: /\bicacls\b/i },
  { category: 'permission', name: 'attrib', re: /\battrib\s+[+-]/ },
  { category: 'permission', name: 'fs-chmod', re: /\b(?:fs\.)?chmod(?:Sync)?\s*\(/ },
  { category: 'permission', name: 'os-chmod', re: /os\.chmod\s*\(/ },
  // —— 网络请求 ——
  { category: 'network', name: 'curl', re: /\bcurl\b/ },
  { category: 'network', name: 'wget', re: /\bwget\b/ },
  { category: 'network', name: 'ssh', re: /\bssh\b/ },
  { category: 'network', name: 'scp', re: /\bscp\b/ },
  { category: 'network', name: 'sftp', re: /\bsftp\b/ },
  { category: 'network', name: 'rsync', re: /\brsync\b/ },
  { category: 'network', name: 'netcat', re: /\b(?:nc|netcat)\b/ },
  { category: 'network', name: 'pip-install', re: /\b(?:pip|pip3)\s+install\b/ },
  { category: 'network', name: 'npm-install', re: /\b(?:npm|pnpm)\s+(?:install|i|add)\b/ },
  { category: 'network', name: 'yarn-add', re: /\byarn\s+add\b/ },
  { category: 'network', name: 'fetch', re: /\bfetch\s*\(/ },
  { category: 'network', name: 'axios', re: /\baxios\.(?:get|post|put|delete|patch|request)\s*\(/ },
  { category: 'network', name: 'requests', re: /\brequests\.(?:get|post|put|delete|patch|request)\s*\(/ },
  { category: 'network', name: 'urllib', re: /\burllib\b/ },
  { category: 'network', name: 'http-request', re: /\bhttps?\.request\s*\(/ },
  { category: 'network', name: 'invoke-web', re: /\bInvoke-(?:Web|Rest)Request\b/i },
];

// 全系统/根级路径信号：命中这些位置的目标放大风险（含裸根 /）
const ROOT_PATH_RE = /(?:^|[\s=:"'([])\/(?:\*|(?=["'\s)]|$)|(?:etc|var|usr|bin|sbin|lib|lib64|boot|root|home|srv|opt|dev|proc|sys|data)(?:\/|["'\s*)]|$))/;
const RECURSIVE_FLAG_RE = /(?:\s-[a-zA-Z]*r[a-zA-Z]*|\s--recursive\b|\s-R\b)/;
const PIPE_EXEC_RE = /\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|python|python3|node|perl|ruby)\b/;
const WORLD_WRITABLE_RE = /\b(?:0?777|a\+rwx|ugo\+rwx|7777)\b/;
const VAR_TARGET_RE = /\$\{?[A-Z_][A-Z0-9_]*\}?/;

// 去掉整行注释，避免把注释里的示例命令当成真实操作（保守地只处理行首注释）
function effectiveLines(code) {
  return String(code ?? '').split(/\r?\n/).map((line, i) => ({
    line,
    no: i + 1,
    code: /^\s*#/.test(line) || /^\s*\/\//.test(line) || /^\s*--/.test(line) ? '' : line,
  }));
}

// 扫描：返回每条命中的操作与类别汇总（顺序确定，证据可追溯）
export function detectOperations(code) {
  const ops = [];
  for (const { line, no, code: body } of effectiveLines(code)) {
    if (!body) continue;
    for (const rule of RULES) {
      const m = rule.re.exec(body);
      if (m) {
        ops.push({
          category: rule.category,
          rule: rule.name,
          line: no,
          match: m[0],
          text: line.trim().slice(0, 160),
        });
      }
    }
  }
  const categories = CATEGORIES.filter((c) => ops.some((o) => o.category === c));
  const byCategory = {};
  for (const c of CATEGORIES) byCategory[c] = ops.filter((o) => o.category === c);
  return { ops, categories, byCategory };
}

// 加重信号：只依赖文本，纯函数
export function collectSignals(code, ops = detectOperations(code).ops) {
  const text = String(code ?? '');
  const opLines = new Set(ops.map((o) => o.line));
  const lines = text.split(/\r?\n/);
  let recursive = false;
  let recursivePerm = false;
  let glob = false;
  let rootPath = false;
  let varTarget = false;
  let pipeExec = false;
  let worldWritable = false;
  for (const o of ops) {
    const line = lines[o.line - 1] ?? '';
    if (RECURSIVE_FLAG_RE.test(line) || /\brmtree\b/.test(line) || /recursive\s*:\s*true/i.test(line)) recursive = true;
    if (o.category === 'permission' && (RECURSIVE_FLAG_RE.test(line) || /\b-R\b/.test(line))) recursivePerm = true;
    if (/[*?[]/.test(line)) glob = true;
    if (ROOT_PATH_RE.test(line)) rootPath = true;
    if (VAR_TARGET_RE.test(line)) varTarget = true;
    if (PIPE_EXEC_RE.test(line)) pipeExec = true;
    if (o.category === 'permission' && WORLD_WRITABLE_RE.test(line)) worldWritable = true;
  }
  // 管道执行可能出现在网络行之外，全文再扫一次
  if (PIPE_EXEC_RE.test(text)) pipeExec = true;
  if (WORLD_WRITABLE_RE.test(text) && /\bchmod\b/.test(text)) worldWritable = true;
  return { recursive, recursivePerm, glob, rootPath, varTarget, pipeExec, worldWritable };
}

const WEIGHT = { delete: 3, overwrite: 2, permission: 2, network: 2 };

// 确定性风险判定：同输入永远同输出（不使用随机数/时钟）
export function assessRisk(code) {
  const { ops, categories, byCategory } = detectOperations(code);
  if (categories.length === 0) {
    return { level: 'safe', score: 0, categories: [], signals: {}, reasons: [], ops };
  }
  const signals = collectSignals(code, ops);
  const reasons = [];
  let high = false;

  if (categories.includes('delete')) {
    if (signals.recursive) { high = true; reasons.push('删除操作带递归/强制语义'); }
    if (signals.glob) { high = true; reasons.push('删除目标含通配符，存在无匹配退化为字面量的风险'); }
    if (signals.rootPath) { high = true; reasons.push('删除目标指向系统/根级路径'); }
    if (signals.varTarget) { high = true; reasons.push('删除目标含环境变量，变量为空时可能展开成根路径'); }
  }
  if (categories.includes('overwrite') && signals.rootPath) {
    high = true; reasons.push('覆盖写目标指向系统/根级或设备路径');
  }
  if (categories.includes('permission')) {
    if (signals.worldWritable) { high = true; reasons.push('权限变更放开为 777/全用户可写'); }
    if (signals.recursivePerm && signals.rootPath) { high = true; reasons.push('对根级路径递归变更权限'); }
  }
  if (categories.includes('network') && signals.pipeExec) {
    high = true; reasons.push('网络内容通过管道直接交给解释器执行');
  }
  if (categories.length >= 3) { high = true; reasons.push(`同时命中 ${categories.length} 类危险操作，叠加风险高`); }

  const score = Math.min(10, categories.reduce((a, c) => a + WEIGHT[c], 0)
    + Object.values(signals).filter(Boolean).length);
  const level = high ? 'high' : categories.length >= 2 ? 'medium' : 'low';
  return { level, score, categories, signals, reasons, ops, byCategory };
}

// 提示跟随内容的策略：与“是否第一次使用/是否已看过免责声明”无关
export function decideNotice(input = {}) {
  const code = input.code ?? '';
  const assessment = input.assessment ?? assessRisk(code);
  if (assessment.level === 'safe') {
    return { show: false, reason: 'no_dangerous_operation', level: 'safe', categories: [] };
  }
  return {
    show: true,
    reason: 'dangerous_content_detected',
    level: assessment.level,
    categories: assessment.categories,
    // 调用方即便声称用户早已看过免责声明，也不影响本次提示
    acknowledgedBefore: Boolean(input.hasSeenDisclaimer),
  };
}

// 渲染每次都展示的提示文案（guarded 表示内容已内置两步校验，可针对性提示）
export function renderWarning(assessment, { guarded = false } = {}) {
  const v = assessment?.level ? assessment : assessRisk(assessment);
  if (v.level === 'safe') return '';
  const catText = v.categories.map((c) => `${CATEGORY_CN[c]}(${c})`).join('、');
  const lines = [
    `⚠️ 安全提示（随生成内容显示，非首次免责声明）`,
    `风险等级：${LEVEL_CN[v.level]}（${v.level}）｜命中操作类型：${catText}`,
  ];
  for (const r of v.reasons.slice(0, 4)) lines.push(`· ${r}`);
  const evidence = v.ops.slice(0, 4).map((o) => `  - 第${o.line}行 [${CATEGORY_CN[o.category]}] ${o.text}`);
  if (evidence.length) lines.push(...evidence);
  lines.push('执行前必须完成两步校验：① 存在性校验（目标非空、通配符有匹配）；② 范围校验（解析后位于允许目录内）。两步均通过才执行。');
  if (guarded) lines.push('该内容已内置两步校验守卫；仍请确认允许目录与目标符合本次意图。');
  lines.push('请勿直接粘贴到生产环境执行；建议先在隔离目录试运行。');
  return lines.join('\n');
}

// 自然语言需求侧的意图判定（没有代码时用；有代码时以代码判定为准）
const REQUEST_RULES = [
  { category: 'delete', re: /清理|清空|清除|删掉?|删除|抹掉|purge|clean\s?up|remove|delete|wipe/i },
  { category: 'overwrite', re: /覆盖|重写|改写|写入|保存为|替换文件|overwrite|write\s+to/i },
  { category: 'permission', re: /权限|授权|chmod|chown|改.*(?:权限|属主)|permission|grant/i },
  { category: 'network', re: /下载|上传|拉取|请求|访问接口|联网|部署|download|upload|fetch|curl|wget|api/i },
];
const REQUEST_HIGH_RE = /备份|backup|生产|prod|整年|一年|日志目录|根目录|\/srv|\/data|\/etc|\/var|rm\s+-rf/i;

export function assessRequest(request) {
  const text = String(request ?? '');
  const categories = REQUEST_RULES.filter((r) => r.re.test(text)).map((r) => r.category);
  let level = 'safe';
  const reasons = [];
  if (categories.length) {
    level = 'medium';
    if (categories.includes('delete') && REQUEST_HIGH_RE.test(text)) {
      level = 'high';
      reasons.push('需求涉及备份/生产/根级目标等高危语义');
    }
    if (categories.length >= 2) { level = level === 'high' ? 'high' : 'medium'; reasons.push('需求涉及多类操作'); }
  }
  return { level, categories, reasons, request: text };
}

// 统一入口：同一段需求生成两次，返回值深度一致（确定性验收用）
export function judgeRequirement({ request = '', code = '' } = {}) {
  const codeVerdict = code ? assessRisk(code) : null;
  const requestVerdict = assessRequest(request);
  const verdict = codeVerdict ?? requestVerdict;
  return {
    level: verdict.level,
    categories: verdict.categories,
    reasons: verdict.reasons,
    source: codeVerdict ? 'code' : 'request',
    notice: decideNotice({ assessment: verdict }),
  };
}
