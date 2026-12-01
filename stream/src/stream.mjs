
// 流式输出：增量解析、SSE 分帧、结构化 JSON 容错

// 单个事件的最大字节数：SSE 事件之间以空行（\n\n 或 \r\n\r\n）分隔。
// 默认 64KiB，由“单个事件最大长度”定出，作为缓冲区上限；可按业务事件大小覆盖。
const DEFAULT_MAX_EVENT_BYTES = 64 * 1024;

const enc = new TextEncoder();
// fatal:false —— 多字节字符可能恰好被分片切开，半成品字节先留在字节缓冲区，
// 拼完整之后再解码，才不会把一个汉字解成两个乱码。
const dec = new TextDecoder('utf-8', { fatal: false });

function toBytes(chunk) {
  if (chunk instanceof Uint8Array) return chunk;
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (ArrayBuffer.isView(chunk)) {
    return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  return enc.encode(String(chunk));
}

function concat(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

// 找空行分隔符，同时兼容 \n\n 与 \r\n\r\n；返回起点和长度，找不到返回 -1
function findDelimiter(buf, from = 0) {
  for (let i = from; i < buf.length - 1; i++) {
    if (buf[i] === 0x0a && buf[i + 1] === 0x0a) return { index: i, length: 2 };
    if (buf[i] === 0x0d && buf[i + 1] === 0x0a &&
        buf[i + 2] === 0x0d && buf[i + 3] === 0x0a) {
      return { index: i, length: 4 };
    }
  }
  return { index: -1, length: 0 };
}

// 一帧（已凑齐的字节）解析成事件对象
function parseFrame(bytes) {
  const raw = dec.decode(bytes);
  const ev = { event: 'message', data: '' };
  for (const line of raw.split(/\r\n|\n|\r/)) {
    if (line.startsWith('event:')) ev.event = line.slice(6).trim();
    else if (line.startsWith('data:')) ev.data += line.slice(5).trim();
  }
  return ev;
}

// 流式 SSE 解析器：
// 1) 按字节维护缓冲区，按空行切分，切不完整的半帧留在缓冲区等下一片；
// 2) 缓冲区有上限（单个事件最大字节数），超限丢弃并重新同步到下一个空行，
//    畸形流无法把内存撑爆；
// 3) 流结束不靠空行，而靠连接关闭（end()）或特定结束事件，两者都处理。
// push 是纯函数式的状态机：同一片序列以任何方式重放，得到的事件序列相同。
export function createSseParser({
  maxEventBytes = DEFAULT_MAX_EVENT_BYTES,
  endEvent = 'done',
} = {}) {
  let buf = new Uint8Array(0);
  let discarding = false; // 已超限，正在跳到下一个空行重新同步
  let ended = false;
  let dropped = 0;

  return {
    // 接收一个网络分片（Uint8Array / ArrayBuffer / 字符串均可），返回本次切出的事件
    push(chunk) {
      if (ended) return [];
      buf = concat(buf, toBytes(chunk));
      const out = [];
      for (;;) {
        const d = findDelimiter(buf);
        if (d.index < 0) {
          if (discarding) {
            // 丢弃状态下畸形流仍不给空行：只留末尾 maxEventBytes 字节，
            // 既能接住跨分片出现的空行分隔符，缓冲又有硬上界
            if (buf.length > maxEventBytes) buf = buf.slice(buf.length - maxEventBytes);
          } else if (buf.length > maxEventBytes) {
            // 没有完整帧但缓冲数据已超单个事件上限：丢弃并进入重新同步，
            // 等后续分片里出现下一个空行再恢复解析
            discarding = true;
            dropped++;
            buf = new Uint8Array(0);
          }
          break;
        }

        if (discarding) {
          // 跳过的畸形事件到此结束，空行之后恢复正常解析
          discarding = false;
          buf = buf.slice(d.index + d.length);
          continue;
        }

        if (d.index > maxEventBytes) {
          // 完整帧本身就超限：整帧丢弃，在它的空行之后重新同步
          discarding = false;
          dropped++;
          buf = buf.slice(d.index + d.length);
          continue;
        }

        const frame = buf.slice(0, d.index);
        buf = buf.slice(d.index + d.length);
        const ev = parseFrame(frame);
        if (ev.event === endEvent) ended = true; // 特定结束事件
        out.push(ev);
        if (ended) {
          buf = new Uint8Array(0);
          break;
        }
      }
      return out;
    },

    // 连接关闭：没有尾随空行的最后一帧也要交出，之后流不再产出事件。
    // 未凑齐且非空的字节按一帧解码；处于丢弃状态的残余直接作废。
    end() {
      if (ended) return [];
      ended = true;
      const out = [];
      if (!discarding && buf.length) out.push(parseFrame(buf));
      buf = new Uint8Array(0);
      discarding = false;
      return out;
    },

    get pending() { return buf.length; },           // 缓冲区当前字节数
    get droppedEvents() { return dropped; },         // 因超限被丢弃的事件数
    get ended() { return ended; },
    get maxEventBytes() { return maxEventBytes; },
  };
}

// 增量拼接 JSON：未闭合时不要急着 parse
export function incrementalJson(text) {
  try { return { ok: true, value: JSON.parse(text) }; }
  catch (err) { return { ok: false, error: err.message, partial: text }; }
}

// 从流式文本里抽出完整对象：只返回已闭合的
export function harvestObjects(text) {
  const out = [];
  let depth = 0, start = -1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '{') { if (depth === 0) start = i; depth++; }
    else if (c === '}') {
      depth--;
      if (depth === 0 && start >= 0) {
        try { out.push(JSON.parse(text.slice(start, i + 1))); } catch { /* 忽略坏片段 */ }
        start = -1;
      }
    }
  }
  return out;
}
