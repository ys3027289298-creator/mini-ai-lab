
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

// 把一帧按任意字节边界切碎重放，事件序列必须一致
function replay(chunks, opts) {
  const p = createSseParser(opts);
  const out = [];
  for (const c of chunks) out.push(...p.push(c));
  out.push(...p.end());
  return out;
}

test('按字节缓冲：多字节字符被分片切开也不乱码', () => {
  const full = new TextEncoder().encode('data: 你好，世界\n\n');
  // 逐字节喂入，必然在某个汉字的 UTF-8 中间切开
  const events = replay([...full].map((b) => Uint8Array.of(b)));
  assert.equal(events.length, 1);
  assert.equal(events[0].data, '你好，世界');
});

test('字节分片与整串重放得到相同事件序列', () => {
  const stream = 'data: 甲\n\nevent: ping\ndata: 乙\n\ndata: 丙\n\n';
  const bytes = new TextEncoder().encode(stream);
  // 三种切法：整串、按 3 字节切、逐字节切
  const whole = replay([stream]);
  const by3 = [];
  for (let i = 0; i < bytes.length; i += 3) by3.push(bytes.slice(i, i + 3));
  const by1 = [...bytes].map((b) => Uint8Array.of(b));
  const expected = whole.map((e) => [e.event, e.data]);
  for (const chunks of [by3, by1]) {
    assert.deepEqual(replay(chunks).map((e) => [e.event, e.data]), expected);
  }
  assert.equal(replay(by1).length, 3);
});

test('超限事件被丢弃并在空行后重新同步', () => {
  const p = createSseParser({ maxEventBytes: 16 });
  const big = 'data: ' + 'x'.repeat(100);
  const out = [];
  // 畸形事件本身不带空行，先撑爆缓冲区
  out.push(...p.push(big));
  assert.equal(p.pending, 0);
  assert.equal(p.droppedEvents, 1);
  // 补上空行结束被丢弃的事件，随后是一个正常事件
  out.push(...p.push('\n\ndata: ok\n\n'));
  assert.deepEqual(out, [{ event: 'message', data: 'ok' }]);
});

test('完整但超限的帧也被丢弃', () => {
  const p = createSseParser({ maxEventBytes: 16 });
  const out = p.push('data: ' + 'x'.repeat(100) + '\n\ndata: ok\n\n');
  assert.deepEqual(out, [{ event: 'message', data: 'ok' }]);
  assert.equal(p.droppedEvents, 1);
  assert.ok(p.pending <= 16);
});

test('连接关闭：无尾随空行的最后一帧由 end 交出', () => {
  const p = createSseParser();
  assert.deepEqual(p.push('data: tail'), []);
  assert.deepEqual(p.end(), [{ event: 'message', data: 'tail' }]);
  assert.equal(p.ended, true);
  // 结束后再来数据不再产出
  assert.deepEqual(p.push('data: late\n\n'), []);
  assert.deepEqual(p.end(), []);
});

test('特定结束事件终止解析', () => {
  const p = createSseParser();
  const out = p.push('event: done\ndata: x\n\ndata: after\n\n');
  assert.equal(out.length, 1);
  assert.equal(out[0].event, 'done');
  assert.equal(p.ended, true);
  assert.equal(p.push('data: after2\n\n').length, 0);
});

test('同一分片序列重放两次事件序列一致', () => {
  const stream = new TextEncoder().encode('data: a\n\ndata: b\n\ndata: c');
  const run = () => {
    const p = createSseParser();
    const out = [];
    for (let i = 0; i < stream.length; i += 5) {
      out.push(...p.push(stream.slice(i, i + 5)));
    }
    out.push(...p.end());
    return out.map((e) => e.data);
  };
  assert.deepEqual(run(), run());
  assert.deepEqual(run(), ['a', 'b', 'c']);
});

test('丢弃状态下畸形流持续无空行，缓冲仍有硬上界', () => {
  const p = createSseParser({ maxEventBytes: 64 });
  for (let i = 0; i < 50; i++) p.push(new TextEncoder().encode('z'.repeat(64)));
  assert.ok(p.pending <= 64, `pending=${p.pending}`);
  assert.equal(p.droppedEvents, 1);
  // 空行到达后仍能与后续正常事件重新同步
  const out = p.push('\n\ndata: fine\n\n');
  assert.deepEqual(out, [{ event: 'message', data: 'fine' }]);
});

test('CRLF 空行同样作为事件边界', () => {
  const p = createSseParser();
  assert.deepEqual(
    p.push('event: ping\r\ndata: 1\r\n\r\ndata: 2\r\n\r\n'),
    [
      { event: 'ping', data: '1' },
      { event: 'message', data: '2' },
    ],
  );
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
