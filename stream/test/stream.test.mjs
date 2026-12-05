
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSseParser, incrementalJson, harvestObjects } from '../src/stream.mjs';

test('单帧解析', () => {
  const p = createSseParser();
  assert.deepEqual(p.push('data: hi\n\n'), [{ event: 'message', data: 'hi' }]);
});
test('跨块拼接', () => {
  const p = createSseParser();
  p.push('data: he');
  assert.deepEqual(p.push('llo\n\n'), [{ event: 'message', data: 'hello' }]);
});
test('多帧一次到达', () => {
  const p = createSseParser();
  assert.equal(p.push('data: a\n\ndata: b\n\n').length, 2);
});
test('事件名被保留', () => {
  const p = createSseParser();
  assert.equal(p.push('event: done\ndata: x\n\n')[0].event, 'done');
});
test('半帧留着等下一块', () => {
  const p = createSseParser();
  p.push('data: x');
  assert.ok(p.pending > 0);
});

test('合法 JSON 解析成功', () => {
  assert.deepEqual(incrementalJson('{"a":1}').value, { a: 1 });
});
test('不完整 JSON 返回部分', () => {
  const r = incrementalJson('{"a":');
  assert.equal(r.ok, false);
  assert.equal(r.partial, '{"a":');
});

test('抽出完整对象', () => {
  assert.deepEqual(harvestObjects('前置{"a":1}后置{"b":2}'), [{ a: 1 }, { b: 2 }]);
});
test('未闭合对象不返回', () => {
  assert.deepEqual(harvestObjects('{"a":1'), []);
});
test('嵌套对象作为一个整体', () => {
  assert.deepEqual(harvestObjects('{"a":{"b":2}}'), [{ a: { b: 2 } }]);
});
test('坏片段被跳过', () => {
  assert.deepEqual(harvestObjects('{bad}{"ok":1}'), [{ ok: 1 }]);
});
