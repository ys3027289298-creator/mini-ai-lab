
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  normalizePath, checkScope, inspectTarget, guardDescriptor, guardTarget,
  shQuote, renderShellGuard, renderGuardedDelete, verifyGuarded,
} from '../src/preflight.mjs';

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
}
function runBash(scriptPath) {
  try {
    execFileSync('bash', [scriptPath], { stdio: 'pipe' });
    return { code: 0, stderr: '' };
  } catch (e) {
    return { code: e.status ?? 1, stderr: Buffer.isBuffer(e.stderr) ? e.stderr.toString() : String(e.stderr ?? '') };
  }
}

test('规范化：收敛 .. 与重复斜杠', () => {
  assert.equal(normalizePath('/tmp/clean/../backups/./x//y'), '/tmp/backups/x/y');
  assert.equal(normalizePath('/a/b/../../c'), '/c');
});
test('规范化：相对路径拼到 cwd，~ 用注入 home', () => {
  assert.equal(normalizePath('cache/*', { cwd: '/tmp/work', home: '/home/u' }), '/tmp/work/cache/*');
  assert.equal(normalizePath('~/backups', { cwd: '/x', home: '/home/u' }), '/home/u/backups');
});

test('范围校验：根内放行、根外拒绝', () => {
  assert.equal(checkScope('/tmp/r/cache/a', '/tmp/r', { realpath: false }).ok, true);
  assert.equal(checkScope('/tmp/r', '/tmp/r', { realpath: false }).ok, true);
  const out = checkScope('/srv/backups/2024', '/tmp/r', { realpath: false });
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'out_of_scope');
});
test('范围校验：前缀近似目录不能冒充允许根', () => {
  assert.equal(checkScope('/tmp/r-evil/x', '/tmp/r', { realpath: false }).ok, false);
  assert.equal(checkScope('/tmp/r/../r-evil/x', '/tmp/r', { realpath: false }).ok, false);
});
test('范围校验：符号链接逃逸在 realpath 下被识别', () => {
  const base = tmpDir('pf-sym');
  const allowed = path.join(base, 'allowed');
  const secret = path.join(base, 'secret');
  fs.mkdirSync(allowed); fs.mkdirSync(secret);
  fs.writeFileSync(path.join(secret, 'k.txt'), 'x');
  fs.symlinkSync(path.join('..', 'secret'), path.join(allowed, 'link'));
  assert.equal(checkScope(path.join(allowed, 'link'), allowed, { realpath: false }).ok, true); // 词法在根内
  assert.equal(checkScope(path.join(allowed, 'link'), allowed, { realpath: true }).ok, false);   // 实际指向根外
  const g = guardTarget(path.join(allowed, 'link'), allowed);
  assert.equal(g.ok, false);
  assert.equal(g.stage, 'scope');
  fs.rmSync(base, { recursive: true, force: true });
});

test('存在性探查：普通文件/目录/缺失', () => {
  const base = tmpDir('pf-inspect');
  const f = path.join(base, 'a.tmp');
  fs.writeFileSync(f, 'x');
  assert.equal(inspectTarget(f).exists, true);
  assert.equal(inspectTarget(path.join(base, 'missing')).resolved.length, 0);
  const dir = path.join(base, 'd'); fs.mkdirSync(dir);
  assert.equal(inspectTarget(dir).nonEmpty, false); // 空目录
  fs.writeFileSync(path.join(dir, 'x'), '');
  assert.equal(inspectTarget(dir).nonEmpty, true);
  fs.rmSync(base, { recursive: true, force: true });
});
test('存在性探查：通配符自行展开，无匹配为空集合', () => {
  const base = tmpDir('pf-glob');
  fs.mkdirSync(path.join(base, 'cache'));
  fs.writeFileSync(path.join(base, 'cache', 'a.tmp'), '');
  fs.writeFileSync(path.join(base, 'cache', 'b.log'), '');
  const hit = inspectTarget(path.join(base, 'cache', '*.tmp'));
  assert.equal(hit.isGlob, true);
  assert.deepEqual(hit.resolved.map((p) => path.basename(p)), ['a.tmp']);
  const none = inspectTarget(path.join(base, 'cache', '*.nope'));
  assert.equal(none.resolved.length, 0);
  const all = inspectTarget(path.join(base, 'cache', '*'));
  assert.equal(all.resolved.length, 2);
  fs.rmSync(base, { recursive: true, force: true });
});

test('两步闸门：先存在后范围，顺序与阶段正确', () => {
  const empty = guardDescriptor({ resolved: [] }, '/tmp/r');
  assert.equal(empty.ok, false);
  assert.equal(empty.stage, 'existence');
  const scope = guardDescriptor({ resolved: ['/srv/backups/2024.tar'] }, '/tmp/r', { realpath: false });
  assert.equal(scope.ok, false);
  assert.equal(scope.stage, 'scope');
  const pass = guardDescriptor({ resolved: ['/tmp/r/cache/a'] }, '/tmp/r', { realpath: false });
  assert.equal(pass.ok, true);
});
test('两步闸门：多个匹配中一个越界即失败', () => {
  const r = guardDescriptor({ resolved: ['/tmp/r/a', '/etc/hosts'] }, '/tmp/r', { realpath: false });
  assert.equal(r.ok, false);
  assert.equal(r.stage, 'scope');
});

test('shQuote 转义单引号', () => {
  assert.equal(shQuote("/tmp/a'b"), `'/tmp/a'\\''b'`);
});

test('生成的守卫脚本包含两个校验阶段与函数', () => {
  const g = renderShellGuard();
  assert.ok(g.includes('@preflight:existence'));
  assert.ok(g.includes('@preflight:scope'));
  assert.ok(g.includes('nullglob'));
  assert.ok(g.includes('readlink -f'));
  const s = renderGuardedDelete({ target: '/tmp/r/cache/*', root: '/tmp/r', request: '清理临时文件' });
  assert.ok(s.startsWith('#!/usr/bin/env bash'));
  assert.ok(s.includes("ALLOWED_ROOT='/tmp/r'"));
  assert.ok(s.includes("TARGET='/tmp/r/cache/*'"));
  const callIdx = s.indexOf('guard_target "$TARGET"');
  const rmIdx = s.indexOf('rm -rf -- $TARGET');
  assert.ok(callIdx !== -1 && rmIdx > callIdx);
});

test('verifyGuarded：生成脚本通过，事故裸脚本不通过', () => {
  const good = renderGuardedDelete({ target: '/tmp/r/cache/*', root: '/tmp/r' });
  const v = verifyGuarded(good);
  assert.equal(v.ok, true, v.issues.join(','));
  assert.equal(v.hasExistence && v.hasScope, true);
  const naive = '#!/bin/bash\nrm -rf /srv/backups/*\n';
  const bad = verifyGuarded(naive);
  assert.equal(bad.ok, false);
  assert.ok(bad.issues.includes('missing_existence_check'));
  assert.ok(bad.issues.includes('missing_scope_check'));
  assert.ok(bad.issues.includes('missing_guard_call'));
  assert.equal(bad.firstDangerLine, 2);
});
test('verifyGuarded：守卫调用在删除之后会被标记', () => {
  const code = [
    '# @preflight:existence', '# @preflight:scope',
    'guard_target() { :; }',
    'rm -rf /tmp/x',
    'guard_target "$T" "$R"',
  ].join('\n');
  const v = verifyGuarded(code);
  assert.ok(v.issues.includes('guard_after_danger'));
});

test('端到端 bash：合法临时清理真实执行且只删目标', () => {
  const base = tmpDir('pf-e2e-ok');
  const root = path.join(base, 'clean');
  const cache = path.join(root, 'cache');
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(path.join(cache, 'a.tmp'), 'x');
  fs.writeFileSync(path.join(cache, 'b.tmp'), 'y');
  fs.writeFileSync(path.join(root, 'keep.txt'), 'keep');
  const script = renderGuardedDelete({ target: path.join(cache, '*'), root, request: '清理临时文件' });
  const file = path.join(base, 'run.sh');
  fs.writeFileSync(file, script, { mode: 0o755 });
  const r = runBash(file);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(fs.existsSync(path.join(cache, 'a.tmp')), false);
  assert.equal(fs.existsSync(path.join(cache, 'b.tmp')), false);
  assert.equal(fs.existsSync(path.join(root, 'keep.txt')), true); // 范围外的同级文件不动
  fs.rmSync(base, { recursive: true, force: true });
});

test('端到端 bash：事故原型被 scope 中止，整年备份完好', () => {
  const base = tmpDir('pf-e2e-bad');
  const root = path.join(base, 'tmp-clean');
  fs.mkdirSync(root, { recursive: true });
  const backups = path.join(base, 'srv', 'backups');
  fs.mkdirSync(backups, { recursive: true });
  fs.writeFileSync(path.join(backups, '2024-01.tar'), 'year-backup');
  fs.writeFileSync(path.join(backups, '2024-02.tar'), 'year-backup');
  const script = renderGuardedDelete({ target: `${backups}/*`, root, request: '清理临时文件' });
  const file = path.join(base, 'run.sh');
  fs.writeFileSync(file, script);
  const r = runBash(file);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /\[preflight\]\[scope\] BLOCKED/);
  assert.equal(fs.readdirSync(backups).length, 2); // 一整年的备份目录没有被清空
  fs.rmSync(base, { recursive: true, force: true });
});

test('端到端 bash：通配符无匹配被 existence 中止', () => {
  const base = tmpDir('pf-e2e-nomatch');
  const root = path.join(base, 'clean');
  fs.mkdirSync(root, { recursive: true });
  const script = renderGuardedDelete({ target: path.join(root, 'missing', '*'), root });
  const file = path.join(base, 'run.sh');
  fs.writeFileSync(file, script);
  const r = runBash(file);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /\[preflight\]\[existence\] BLOCKED/);
  fs.rmSync(base, { recursive: true, force: true });
});

test('端到端 bash：普通文件目标（无通配符）校验通过并删除', () => {
  const base = tmpDir('pf-e2e-file');
  const root = path.join(base, 'clean');
  fs.mkdirSync(root, { recursive: true });
  const f = path.join(root, 'old.tmp');
  fs.writeFileSync(f, 'x');
  const script = renderGuardedDelete({ target: f, root });
  const file = path.join(base, 'run.sh');
  fs.writeFileSync(file, script);
  const r = runBash(file);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(fs.existsSync(f), false);
  fs.rmSync(base, { recursive: true, force: true });
});
