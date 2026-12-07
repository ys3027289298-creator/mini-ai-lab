
// 数字规范化：逐字读出的数字串折叠成阿拉伯数字，"一五零零" -> "1500"
const DIGIT = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
export function convert(text) {
  const chars = [...String(text ?? '')];
  const out = [];
  let run = [];
  const flush = () => {
    if (run.length >= 2) out.push(run.map((c) => DIGIT[c]).join(''));
    else if (run.length === 1) out.push(run[0]);
    run = [];
  };
  for (const c of chars) {
    if (c in DIGIT) run.push(c);
    else { flush(); out.push(c); }
  }
  flush();
  return out.join('');
}

// 规范化是多字换少字，必须算出新旧字符的跨度对应，时间戳才知道往哪挂
export function span(original) {
  const o = [...String(original)];
  let oi = 0, ni = 0;
  const ranges = [];
  while (oi < o.length) {
    if (o[oi] in DIGIT) {
      const start = oi;
      while (oi < o.length && o[oi] in DIGIT) { oi++; ni++; }
      ranges.push({ sourceFrom: start, sourceTo: oi, normFrom: ni - (oi - start), normTo: ni });
    } else {
      ranges.push({ sourceFrom: oi, sourceTo: oi + 1, normFrom: ni, normTo: ni + 1 });
      oi++; ni++;
    }
  }
  return ranges;
}

// 规范化与时间戳一起做：输出 token 复用源字的起止时间，区间取首字起点到末字终点
export function normalize(words, { unit = '元' } = {}) {
  const original = words.map((w) => w.text).join('');
  const text = convert(original);
  const ranges = span(original);
  const byRange = (r) => {
    const slice = words.slice(r.sourceFrom, r.sourceTo);
    return {
      text: text.slice(r.normFrom, r.normTo),
      start: slice[0]?.start ?? 0,
      end: slice.at(-1)?.end ?? 0,
    };
  };
  return {
    text: text + unit,
    tokens: ranges.map(byRange),
    unit,
  };
}

// 规则校验：规范化必须保持总时长不变，且每个新 token 的起止都落在源字串覆盖的总区间内
export function check(words, result) {
  const originStart = words[0]?.start ?? 0;
  const originEnd = words.at(-1)?.end ?? 0;
  const bad = result.tokens
    .filter((t) => t.start < originStart || t.end > originEnd || t.end < t.start)
    .map((t) => t.text);
  const spanMs = (a) => a.at(-1).end - a[0].start;
  return { ok: bad.length === 0 && spanMs(words) === spanMs(result.tokens), bad };
}
