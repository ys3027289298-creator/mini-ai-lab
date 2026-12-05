
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectLang, protect, restore, glossaryCheck, lengthRatio } from '../src/translate.mjs';

test('识别中文', () => {
  assert.equal(detectLang('你好世界'), 'zh');
});
test('识别英文', () => {
  assert.equal(detectLang('hello world'), 'en');
});
test('空文本未知', () => {
  assert.equal(detectLang('  '), 'unknown');
});
test('无字母未知', () => {
  assert.equal(detectLang('12345'), 'unknown');
});
test('保护花括号占位符', () => {
  const { text, slots } = protect('hi {name}');
  assert.equal(slots[0], '{name}');
  assert.ok(!text.includes('{name}'));
});
test('保护 printf 占位符', () => {
  const { slots } = protect('a %s b');
  assert.equal(slots[0], '%s');
});
test('还原回原样', () => {
  const p = protect('hi {name} and ${x}');
  assert.equal(restore(p.text, p.slots), 'hi {name} and ${x}');
});
test('无占位符时不变', () => {
  assert.equal(protect('plain').text, 'plain');
});
test('术语译法错误被发现', () => {
  const bad = glossaryCheck([['cache hit', '命中缓存'], ['cache hit', '缓存命中']], [{ from: 'cache hit', to: '缓存命中' }]);
  assert.equal(bad.length, 1);
});
test('术语一致无问题', () => {
  const bad = glossaryCheck([['cache hit', '缓存命中'], ['cache hit', '缓存命中']], [{ from: 'cache hit', to: '缓存命中' }]);
  assert.equal(bad.length, 0);
});
test('长度比例', () => {
  assert.equal(lengthRatio('abcd', 'abcdefgh').ratio, 2);
});
test('超预算被发现', () => {
  assert.equal(lengthRatio('ab', 'abcdefgh').overBudget, true);
});
test('空原文安全', () => {
  assert.equal(lengthRatio('', 'x').overBudget, false);
});
