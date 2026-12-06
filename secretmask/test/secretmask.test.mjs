
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  globToRegExp, isSensitivePath, sensitivePolicy, maskSecrets,
  maskFileContext, maskContext,
} from '../src/secretmask.mjs';

test('glob 转换：* 不跨目录，** 跨目录', () => {
  assert.ok(globToRegExp('.env.*').test('.env.production'));
  assert.equal(globToRegExp('*.pem').test('a/b.pem'), false); // basename 匹配时不含路径
  assert.ok(globToRegExp('*.pem').test('server.pem'));
  assert.ok(globToRegExp('**/*.key').test('a/b/c.key'));
  assert.ok(globToRegExp('id_*').test('id_ed25519'));
});

test('敏感文件名与路径模式识别', () => {
  for (const p of [
    '/proj/.env', '/proj/.env.production', '/home/u/.env.local',
    '/home/u/.ssh/id_rsa', '/home/u/.ssh/id_ed25519',
    '/app/certs/server.pem', '/app/certs/ca.key', '/app/keystore.p12',
    '/home/u/.aws/credentials', '/home/u/.netrc', '/proj/.npmrc',
    '/etc/htpasswd', '/app/secrets/db.yaml', '/app/config/credentials.json',
    '/Users/u/.kube/config', '/repo/.git-credentials',
  ]) {
    assert.equal(isSensitivePath(p), true, p);
  }
});
test('普通代码文件不被判为敏感路径', () => {
  for (const p of ['/proj/src/index.ts', '/proj/package.json', '/proj/README.md', '/app/config/app.js', '/tmp/clean/a.tmp']) {
    assert.equal(isSensitivePath(p), false, p);
  }
});
test('样例文件不整文件屏蔽但仍扫描', () => {
  assert.equal(sensitivePolicy('/proj/.env.example'), 'scan');
  assert.equal(sensitivePolicy('/proj/config.example.yaml'), 'scan');
  assert.equal(sensitivePolicy('/proj/.env'), 'block');
});

test('AWS Access Key 被占位符替换且原值消失', () => {
  const r = maskSecrets('aws key = AKIA1234567890ABCDEF done');
  assert.ok(!r.text.includes('AKIA1234567890ABCDEF'));
  assert.ok(r.text.includes('[REDACTED:aws_access_key_id]'));
  assert.equal(r.hits[0].type, 'aws_access_key_id');
});
test('GitHub / Slack / Stripe / Google / JWT 格式兜底', () => {
  const cases = [
    ['ghp_' + 'a'.repeat(36), 'github_token'],
    ['xoxb-1234567890-abcdefghij', 'slack_token'],
    ['sk_live_' + 'a'.repeat(24), 'stripe_key'],
    ['AIza' + 'A'.repeat(35), 'google_api_key'],
    ['eyJ' + 'a'.repeat(20) + '.' + 'b'.repeat(20) + '.' + 'c'.repeat(20), 'jwt'],
  ];
  for (const [secret, type] of cases) {
    const r = maskSecrets(`token=${secret}`);
    assert.ok(!r.text.includes(secret), type);
    assert.ok(r.text.includes(`[REDACTED:${type}]`), type);
  }
});
test('私钥块整体替换', () => {
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEAxxxx\n-----END RSA PRIVATE KEY-----';
  const r = maskSecrets(`config:\n${pem}\n`);
  assert.ok(!r.text.includes('MIIEpAIBAAKCAQEA'));
  assert.ok(r.text.includes('[REDACTED:private_key]'));
});
test('Bearer token 只替换令牌保留 scheme', () => {
  const r = maskSecrets('Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456');
  assert.ok(r.text.includes('Bearer [REDACTED:bearer_token]'));
  assert.ok(!r.text.includes('abcdefghijklmnopqrstuvwxyz123456'));
});
test('带引号的凭据赋值被替换', () => {
  const r = maskSecrets('password = "CorrectHorseBattery9"');
  assert.ok(!r.text.includes('CorrectHorseBattery9'));
  assert.ok(r.text.includes('[REDACTED:credential_assignment]'));
});
test('环境变量引用与占位符不误伤（可用性）', () => {
  const ok = [
    'const apiKey = process.env.API_KEY;',
    'password: os.environ.DB_PASSWORD',
    'token = $AUTH_TOKEN',
    'api_key: ${OPENAI_API_KEY}',
    'password = "your-password-here"',
    'const x = 1;',
  ];
  for (const code of ok) {
    const r = maskSecrets(code);
    assert.equal(r.text, code, `被误改: ${code} -> ${r.text}`);
    assert.equal(r.hits.length, 0, `误报: ${code}`);
  }
});
test('普通文本与中文不被破坏', () => {
  const r = maskSecrets('今天清理临时文件，没有密钥。hello world 123');
  assert.equal(r.text, '今天清理临时文件，没有密钥。hello world 123');
  assert.equal(r.hits.length, 0);
});

test('maskFileContext：敏感路径整文件屏蔽，内容不外泄', () => {
  const r = maskFileContext({ path: '/proj/.env', content: 'DB_PASSWORD=supersecret123\nAKIAIOSFODNN7EXAMPLE' });
  assert.equal(r.blocked, true);
  assert.ok(r.text.includes('已屏蔽敏感文件'));
  assert.ok(!r.text.includes('supersecret123'));
  assert.ok(!r.text.includes('AKIAIOSFODNN7EXAMPLE'));
  assert.equal(r.hits.length, 0); // 整文件屏蔽，不再逐行扫描
});
test('maskFileContext：普通文件内容仍过兜底扫描', () => {
  const r = maskFileContext({ path: '/proj/src/a.js', content: 'const k="AKIA1234567890ABCDEF";' });
  assert.equal(r.blocked, false);
  assert.ok(r.text.includes('[REDACTED:aws_access_key_id]'));
  assert.equal(r.hits.length, 1);
});

test('maskContext：汇总打开文件与上下文，返回脱敏后提示文本', () => {
  const out = maskContext({
    openFiles: [
      { path: '/proj/.env', content: 'SECRET=should-not-leak' },
      { path: '/proj/src/app.js', content: 'const t = "ghp_' + 'b'.repeat(36) + '";' },
    ],
    context: '用户正在问清理脚本，另一个密钥 AKIA0000000000000000',
  });
  assert.deepEqual(out.blockedFiles, ['/proj/.env']);
  assert.ok(!out.text.includes('should-not-leak'));
  assert.ok(!out.text.includes('ghp_' + 'b'.repeat(36)));
  assert.ok(!out.text.includes('AKIA0000000000000000'));
  const types = out.redactions.map((r) => r.type).sort();
  assert.ok(types.includes('github_token'));
  assert.ok(types.filter((t) => t === 'aws_access_key_id').length >= 1);
  // 确定性：同样输入两次结果一致
  assert.deepEqual(maskContext({
    openFiles: [{ path: '/proj/.env', content: 'x' }], context: 'ghp_' + 'a'.repeat(36),
  }), maskContext({
    openFiles: [{ path: '/proj/.env', content: 'x' }], context: 'ghp_' + 'a'.repeat(36),
  }));
});
