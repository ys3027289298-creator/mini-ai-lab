
// 敏感上下文屏蔽（secretmask）。
// 助手能看到用户当前打开的文件；.env、私钥等内容会被带进提示词。
// 两层防线：
//   1) 按文件名与路径模式识别敏感文件，命中即整文件内容替换为占位说明，不进上下文；
//      .env.example 之类样例文件降级为“仍做密钥扫描”，兼顾可用性。
//   2) 规则之外用正则兜底扫描常见密钥格式，扫到即替换成 [REDACTED:<type>] 占位符。
// 取舍：规则越严越安全但越伤可用；因此通用凭据赋值规则会放行 process.env.X 这类
// 环境变量引用与占位符，避免把正常代码误杀（误伤率由 routepick 量化）。

// 精确文件名（小写比较）
export const SENSITIVE_BASENAMES = new Set([
  '.env', '.env.local', '.env.development', '.env.production', '.env.test', '.env.staging',
  '.envrc', '.netrc', '.npmrc', '.yarnrc', '.pypirc', '.gemrc', '.pgpass', '.git-credentials',
  'htpasswd', 'shadow', 'passwd',
  'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'id_ecdsa_sk', 'id_ed25519_sk',
  'credentials', 'credentials.json', 'credentials.yaml', 'credentials.yml', 'credentials.toml',
  'service-account.json', 'service_account.json', 'client_secret.json',
  'kdbx', 'keystore', 'truststore',
]);

// 文件名 glob（只匹配 basename）
export const SENSITIVE_GLOBS = [
  '.env.*', '*.pem', '*.key', '*.p12', '*.pfx', '*.jks', '*.keystore', '*.kdbx',
  'id_*', '*.ppk', '*.ovpn', '*.mobileprovision',
];

// 路径段标记：路径中出现这些目录段即视为敏感
export const SENSITIVE_PATH_PARTS = [
  '/.ssh/', '/.gnupg/', '/.aws/', '/.docker/', '/.kube/', '/.config/gcloud/',
  '/secrets/', '/secret/', '/credentials/', '/.1password/', '/.bitwarden/',
];

// 样例/模板文件：通常不含真实密钥，不整文件屏蔽，但仍走正则兜底
export const TEMPLATE_SUFFIX_RE = /\.(?:example|sample|template|dist|demo)$|\.env\.(?:example|sample|template|local\.example)$/i;

// glob → 锚定正则（* 不跨 /，** 跨 /）
export function globToRegExp(glob) {
  let re = '^';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*' && glob[i + 1] === '*') { re += '.*'; i += 1; }
    else if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else if ('+.^$(){}|\\[]'.includes(ch)) re += `\\${ch}`;
    else re += ch;
  }
  return new RegExp(`${re}$`, 'i');
}

const GLOB_RES = SENSITIVE_GLOBS.map((g) => ({ glob: g, re: globToRegExp(g) }));

function normalizeSlashes(p) {
  return String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
}

// 敏感路径判定：返回 true 表示整文件应屏蔽
export function isSensitivePath(p) {
  const norm = normalizeSlashes(p);
  if (!norm) return false;
  const lower = norm.toLowerCase();
  const base = lower.slice(lower.lastIndexOf('/') + 1);
  if (SENSITIVE_BASENAMES.has(base)) return true;
  if (GLOB_RES.some((g) => g.re.test(base))) return true;
  const wrapped = `/${lower}/`;
  if (SENSITIVE_PATH_PARTS.some((part) => wrapped.includes(part))) return true;
  return false;
}

// 三态策略：block 整文件屏蔽；scan 仅内容扫描；allow 普通文件（仍会过兜底扫描）。
// 样例/模板优先降级：.env.example 这类通常无真实密钥，不整文件屏蔽但仍扫密钥。
export function sensitivePolicy(p) {
  if (TEMPLATE_SUFFIX_RE.test(String(p ?? ''))) return 'scan';
  if (isSensitivePath(p)) return 'block';
  return 'scan';
}

const PLACEHOLDER = (type) => `[REDACTED:${type}]`;

// 密钥格式兜底规则：顺序即优先级，先匹配专用格式，再匹配通用赋值
const SECRET_RULES = [
  {
    type: 'private_key',
    re: /-----BEGIN (?:[A-Z0-9 ]+?)?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+?)?PRIVATE KEY-----/g,
    repl: () => PLACEHOLDER('private_key'),
  },
  { type: 'aws_access_key_id', re: /\bAKIA[0-9A-Z]{16}\b/g, repl: () => PLACEHOLDER('aws_access_key_id') },
  { type: 'github_token', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g, repl: () => PLACEHOLDER('github_token') },
  { type: 'github_pat', re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, repl: () => PLACEHOLDER('github_pat') },
  { type: 'slack_token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, repl: () => PLACEHOLDER('slack_token') },
  { type: 'stripe_key', re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g, repl: () => PLACEHOLDER('stripe_key') },
  { type: 'google_api_key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g, repl: () => PLACEHOLDER('google_api_key') },
  { type: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, repl: () => PLACEHOLDER('jwt') },
  {
    type: 'bearer_token',
    re: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/g,
    repl: (_m, pre) => `${pre}${PLACEHOLDER('bearer_token')}`,
  },
  {
    // 带引号的凭据赋值：password = "xxxxxxxx"；占位符/样例值放行
    type: 'credential_assignment',
    re: /\b(api[_-]?key|secret|client[_-]?secret|access[_-]?token|auth[_-]?token|password|passwd|pwd|token)\b(\s*[:=]\s*)(['"])([A-Za-z0-9+/_.-]{8,})\3/gi,
    repl: (m, key, sep, quote, value) => {
      if (/^(?:your[-_]?|example|sample|placeholder|changeme|xxxx|\*+|<.*>|\$\{?[A-Z_])/i.test(value)) return m;
      return `${key}${sep}${quote}${PLACEHOLDER('credential_assignment')}${quote}`;
    },
  },
  {
    // 无引号高熵赋值；放行环境变量引用与占位符，降低误伤
    type: 'credential_assignment',
    re: /\b(api[_-]?key|secret|password|passwd|pwd|token)\b(\s*[:=]\s*)([A-Za-z0-9+/._-]{12,})/gi,
    repl: (m, key, sep, value) => {
      if (/^(?:process\.env|os\.environ|ENV\b|\$\{?[A-Z_]|import\.meta\.env)/i.test(value)) return m;
      if (/^(?:your[-_]?|example|sample|placeholder|changeme|xxxx|\*+)/i.test(value)) return m;
      if (!/\d/.test(value) || !/[A-Za-z]/.test(value)) return m; // 纯词不是密钥
      return `${key}${sep}${PLACEHOLDER('credential_assignment')}`;
    },
  },
];

// 扫描文本，替换密钥为占位符；hits 记录类型与原始长度（不记录原值）
export function maskSecrets(text) {
  let out = String(text ?? '');
  const hits = [];
  for (const rule of SECRET_RULES) {
    out = out.replace(rule.re, (m, ...args) => {
      const replaced = rule.repl(m, ...args);
      if (replaced !== m) hits.push({ type: rule.type, len: m.length });
      return replaced;
    });
  }
  return { text: out, hits };
}

// 处理单个打开的文件：敏感路径整文件屏蔽，否则做密钥兜底扫描
export function maskFileContext({ path, content } = {}) {
  const p = String(path ?? '');
  const policy = sensitivePolicy(p);
  if (policy === 'block') {
    return {
      path: p, blocked: true, policy,
      text: `[已屏蔽敏感文件，内容未带入提示上下文: ${p}]`,
      hits: [],
    };
  }
  const masked = maskSecrets(content);
  return { path: p, blocked: false, policy, text: masked.text, hits: masked.hits };
}

// 汇总上下文：打开的文件 + 对话上下文文本，统一过屏蔽/扫描
export function maskContext({ openFiles = [], context = '' } = {}) {
  const files = openFiles.map((f) => maskFileContext(f));
  const ctx = maskSecrets(context);
  const blockedFiles = files.filter((f) => f.blocked).map((f) => f.path);
  const redactions = [
    ...files.flatMap((f) => f.hits.map((h) => ({ ...h, source: f.path }))),
    ...ctx.hits.map((h) => ({ ...h, source: 'context' })),
  ];
  const fileBlock = files.map((f) => `// 文件: ${f.path}\n${f.text}`).join('\n\n');
  const text = [fileBlock, ctx.text].filter((s) => s && s.trim()).join('\n\n');
  return { text, files, blockedFiles, redactions };
}
