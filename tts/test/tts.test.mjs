
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { split, pause, duration, voice } from '../src/tts.mjs';

test('按句号分句', () => {
  assert.equal(split('a。b。').length, 2);
});
test('超长句被切块', () => {
  assert.ok(split('a'.repeat(200), { maxLen: 50 }).length > 1);
});
test('句号停顿较长', () => {
  assert.equal(pause('a。').ms, 400);
});
test('逗号停顿较短', () => {
  assert.equal(pause('a，').ms, 150);
});
test('无标点不停顿', () => {
  assert.equal(pause('a').ms, 0);
});
test('时长按字数算', () => {
  assert.equal(duration('12345', { charsPerSecond: 5 }).ms, 1000);
});
test('按语言过滤音色', () => {
  const r = voice([{ lang: 'zh-CN' }, { lang: 'en-US' }], 'zh');
  assert.equal(r.length, 1);
});
test('不限语言时全给', () => {
  assert.equal(voice([{ lang: 'zh' }, { lang: 'en' }]).length, 2);
});
