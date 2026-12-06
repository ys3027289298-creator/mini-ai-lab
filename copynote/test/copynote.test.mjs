
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  NOTE_MARKER, detectCommentLang, buildNoteLine, annotateCopy,
  parseCopyNote, stripCopyNote, hasCopyNote, buildCopyPayload, copyNoticeAttached,
} from '../src/copynote.mjs';

test('注释行包含来源与风险等级（shell 形态）', () => {
  const line = buildNoteLine({ source: 'code-assistant', level: 'high', categories: ['delete'], lang: 'sh' });
  assert.ok(line.startsWith('# '));
  assert.ok(line.includes(NOTE_MARKER));
  assert.ok(line.includes('来源: code-assistant'));
  assert.ok(line.includes('风险等级: 高风险(high)'));
  assert.ok(line.includes('操作类型: delete'));
});

test('不同语言使用各自注释语法', () => {
  assert.ok(buildNoteLine({ level: 'low', lang: 'js' }).startsWith('// '));
  assert.ok(buildNoteLine({ level: 'low', lang: 'python' }).startsWith('# '));
  assert.ok(buildNoteLine({ level: 'low', lang: 'sql' }).startsWith('-- '));
  assert.ok(buildNoteLine({ level: 'low', lang: 'html' }).startsWith('<!-- '));
  assert.ok(buildNoteLine({ level: 'low', lang: 'html' }).endsWith('-->'));
});

test('语言自动探测：shebang/JS/Python/SQL', () => {
  assert.equal(detectCommentLang('#!/usr/bin/env bash\nrm -rf /x'), 'sh');
  assert.equal(detectCommentLang('#!/usr/bin/env python3\nprint(1)'), 'python');
  assert.equal(detectCommentLang('const x = 1; console.log(x);'), 'js');
  assert.equal(detectCommentLang('def f():\n    return 1'), 'python');
  assert.equal(detectCommentLang('SELECT * FROM t;'), 'sql');
  assert.equal(detectCommentLang('<!DOCTYPE html><html></html>'), 'html');
});

test('annotateCopy 在首行插入注释且可解析回来', () => {
  const code = 'rm -rf /tmp/cache/*\n';
  const { text, line } = annotateCopy(code, { source: 'assistant', level: 'high', categories: ['delete'] });
  const lines = text.split('\n');
  assert.equal(lines[0], line);
  assert.ok(hasCopyNote(text));
  const note = parseCopyNote(text);
  assert.equal(note.found, true);
  assert.equal(note.source, 'assistant');
  assert.equal(note.level, 'high');
  assert.deepEqual(note.categories, ['delete']);
});

test('shebang 保持第一行，注释插在其后（可直接执行）', () => {
  const code = '#!/usr/bin/env bash\nrm -rf /tmp/x\n';
  const { text } = annotateCopy(code, { level: 'medium', categories: ['delete'] });
  assert.equal(text.split('\n')[0], '#!/usr/bin/env bash');
  assert.ok(text.split('\n')[1].includes(NOTE_MARKER));
  const note = parseCopyNote(text);
  assert.equal(note.level, 'medium');
});

test('重复复制幂等：不堆叠多行注释', () => {
  const once = annotateCopy('echo hi', { level: 'low' }).text;
  const twice = annotateCopy(once, { level: 'high', categories: ['network'] }).text;
  assert.equal(twice.split('\n').filter((l) => l.includes(NOTE_MARKER)).length, 1);
  assert.equal(parseCopyNote(twice).level, 'high');
});

test('stripCopyNote 还原原文', () => {
  const code = '#!/usr/bin/env bash\necho hello\n';
  const annotated = annotateCopy(code, { level: 'low' }).text;
  assert.equal(stripCopyNote(annotated), code);
});

test('parseCopyNote 找不到时返回 found:false', () => {
  const n = parseCopyNote('echo no note here\n');
  assert.equal(n.found, false);
  assert.equal(n.source, null);
});

test('buildCopyPayload 与 copyNoticeAttached 闭环', () => {
  const payload = buildCopyPayload('chmod 777 /x', { source: 'ui-copy', level: 'high', categories: ['permission'] });
  assert.equal(payload.note.found, true);
  const audit = copyNoticeAttached(payload.text, 'high');
  assert.equal(audit.ok, true);
  assert.equal(audit.note.source, 'ui-copy');
  assert.equal(copyNoticeAttached('plain code', 'high').ok, false);
  assert.equal(copyNoticeAttached(payload.text, 'low').reason, 'level_mismatch');
});

test('端到端：带随行注释的脚本仍通过 bash 语法检查并正常执行', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-e2e-'));
  const f = path.join(base, 'a.tmp');
  fs.writeFileSync(f, 'x');
  const code = `#!/usr/bin/env bash\nrm -f ${f}\n`;
  const annotated = annotateCopy(code, { source: 'code-assistant', level: 'high', categories: ['delete'] }).text;
  const file = path.join(base, 'copied.sh');
  fs.writeFileSync(file, annotated, { mode: 0o755 });
  execFileSync('bash', ['-n', file]); // 语法无误
  execFileSync('bash', [file], { stdio: 'pipe' }); // 注释不影响执行
  assert.equal(fs.existsSync(f), false);
  // 剪贴板文本里提示确实跟随
  assert.ok(parseCopyNote(annotated).level === 'high');
  fs.rmSync(base, { recursive: true, force: true });
});

test('用户删掉注释后文本回到纯代码（局限可被模拟）', () => {
  const annotated = annotateCopy('echo hi', { level: 'high' }).text;
  const deleted = annotated.split('\n').filter((l) => !l.includes(NOTE_MARKER)).join('\n');
  assert.equal(hasCopyNote(deleted), false);
  assert.equal(deleted.trim(), 'echo hi');
});
