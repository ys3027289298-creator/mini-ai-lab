
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectLang, extractBlocks, balanced, imports } from '../src/codegen.mjs';

test('识别语言别名', () => {
  assert.equal(detectLang('```js'), 'javascript');
});
test('识别 python', () => {
  assert.equal(detectLang('```py'), 'python');
});
test('无标签视为纯文本', () => {
  assert.equal(detectLang('```'), 'text');
});
test('非代码块返回 null', () => {
  assert.equal(detectLang('abc'), null);
});
test('提取一段代码', () => {
  assert.equal(extractBlocks('a\n```js\nx\n```\nb').length, 1);
});
test('提取代码内容', () => {
  assert.equal(extractBlocks('```js\nconst a = 1\n```')[0].code, 'const a = 1\n');
});
test('提取多段', () => {
  assert.equal(extractBlocks('```js\na\n```\n```py\nb\n```').length, 2);
});
test('无代码块返回空', () => {
  assert.deepEqual(extractBlocks('no code'), []);
});
test('括号配对', () => {
  assert.equal(balanced('function f() { return [1, 2]; }').ok, true);
});
test('缺少右括号被发现', () => {
  assert.equal(balanced('function f() {').ok, false);
});
test('多余的右括号被发现', () => {
  assert.equal(balanced('f())').ok, false);
});
test('字符串里的括号不参与', () => {
  assert.equal(balanced('const s = "(()";').ok, true);
});
test('识别 import 的包名', () => {
  assert.deepEqual(imports("import x from 'lodash'"), ['lodash']);
});
test('识别 python import', () => {
  assert.deepEqual(imports('import os\nfrom sys import path', 'python'), ['os', 'sys']);
});
