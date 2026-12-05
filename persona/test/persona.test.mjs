
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tone, sanitize, fitLength, consistent } from '../src/persona.mjs';

test('正式风格有禁用词', () => {
  assert.ok(tone('formal').forbid.length > 0);
});
test('未知风格回退正式', () => {
  assert.ok(tone('x').forbid.includes('哈哈'));
});
test('去掉禁用词', () => {
  assert.equal(sanitize('哈哈好的', ['哈哈']).text, '好的');
});
test('记录命中的词', () => {
  assert.deepEqual(sanitize('嗯呢', ['嗯']).hit, ['嗯']);
});
test('无禁用词原样', () => {
  assert.equal(sanitize('正常', ['哈哈']).text, '正常');
});
test('短文本不截断', () => {
  assert.equal(fitLength('短').trimmed, false);
});
test('长文本按句截断', () => {
  const r = fitLength('第一句。第二句。第三句。', { softMax: 6 });
  assert.ok(r.text.endsWith('。'));
});
test('截断被标记', () => {
  assert.equal(fitLength('x'.repeat(400)).trimmed, true);
});
test('人格一致', () => {
  assert.equal(consistent([{ persona: 'formal' }], 'formal').ok, true);
});
test('人格不一致被发现', () => {
  assert.equal(consistent([{ persona: 'formal' }], 'friendly').ok, false);
});
test('空历史视为一致', () => {
  assert.equal(consistent([], 'formal').ok, true);
});
