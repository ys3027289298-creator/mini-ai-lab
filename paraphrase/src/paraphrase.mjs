
// 改写：相似度约束、长度控制、关键实体保留
export function jaccard(a, b) {
  const sa = new Set(String(a ?? "").split(/\s+/).filter(Boolean));
  const sb = new Set(String(b ?? "").split(/\s+/).filter(Boolean));
  if (!sa.size && !sb.size) return 1;
  let inter = 0;
  for (const x of sa) if (sb.has(x)) inter++;
  return inter / (sa.size + sb.size - inter);
}

// 可接受：改了但没改太多，太低是同义重复，太高是没改动
export function acceptable(original, rewritten, { min = 0.2, max = 0.8 } = {}) {
  const s = jaccard(original, rewritten);
  if (s < min) return { ok: false, reason: "too_different", score: s };
  if (s > max) return { ok: false, reason: "too_similar", score: s };
  return { ok: true, score: s };
}

// 实体保留：数字、专有名词不能被改掉
export function keepEntities(original, rewritten) {
  const ents = String(original ?? "").match(/\d+(\.\d+)?/g) ?? [];
  const missing = ents.filter((e) => !String(rewritten).includes(e));
  return { ok: missing.length === 0, missing };
}

// 长度：改写后不能膨胀太多，膨胀意味着加了原文没有的内容
export function lengthOk(original, rewritten, { maxRatio = 1.5 } = {}) {
  const a = String(original ?? "").length;
  const b = String(rewritten ?? "").length;
  if (a === 0) return { ok: b === 0 };
  return { ok: b / a <= maxRatio, ratio: b / a };
}

// ---------------------------------------------------------------------------
// 审核复盘后补齐的三条出厂校验：
//   1. 数字/信息保留率必须是 100%（三点二倍不能写成数倍）
//   2. 相似度下限按内容性质定，通用红线 0.25，低于即整段重写
//   3. 否定词单独核对，原文有否定而结果把否定改没的一律退回
// 三条都在返回之前跑完，任一不过就重试；两次重试仍不过则退回原文。
// ---------------------------------------------------------------------------

// 相似度通用红线：低于 0.25 等于重写，不再算“改写”
export const REWRITE_SIMILARITY_FLOOR = 0.25;

// 内容性质 -> 相似度下限。合同措辞要贴着原文，容忍度低、下限高；
// 营销文案允许更大幅度的重写，下限压到通用红线。阈值是策略数据，可按业务调。
export const CONTENT_KINDS = {
  contract: { key: "contract", label: "合同类", minSimilarity: 0.5 },
  marketing: { key: "marketing", label: "营销类", minSimilarity: REWRITE_SIMILARITY_FLOOR },
  general: { key: "general", label: "通用", minSimilarity: REWRITE_SIMILARITY_FLOOR },
};

export function similarityFloor(kind) {
  return CONTENT_KINDS[kind]?.minSimilarity ?? REWRITE_SIMILARITY_FLOOR;
}

// 中文数字：零〇一二两三四五六七八九，以及十百千万亿和小数点“点”
const CN_DIGIT = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4,
  五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

// 把“十二 / 二十 / 三百 / 一万两千”这类中文整数写成数值
export function parseChineseInteger(raw) {
  let total = 0;
  let section = 0;
  let digit = 0;
  for (const ch of String(raw ?? "")) {
    if (ch in CN_DIGIT) {
      digit = CN_DIGIT[ch];
    } else if (ch === "十") {
      section += (digit || 1) * 10;
      digit = 0;
    } else if (ch === "百") {
      section += digit * 100;
      digit = 0;
    } else if (ch === "千") {
      section += digit * 1000;
      digit = 0;
    } else if (ch === "万") {
      total += (section + digit) * 10000;
      section = 0;
      digit = 0;
    } else if (ch === "亿") {
      total += (section + digit) * 100000000;
      section = 0;
      digit = 0;
    }
  }
  return total + section + digit;
}

// 把“三点二 / 零点五 / 三点二五”这类中文小数写成数值
export function parseChineseNumber(raw) {
  const text = String(raw ?? "");
  const dot = text.indexOf("点");
  if (dot === -1) return parseChineseInteger(text);
  const intPart = text.slice(0, dot);
  const fracPart = text.slice(dot + 1);
  let frac = "";
  for (const ch of fracPart) {
    if (ch in CN_DIGIT) frac += String(CN_DIGIT[ch]);
  }
  if (frac === "") return parseChineseInteger(intPart);
  return Number(`${parseChineseInteger(intPart)}.${frac}`);
}

const NUMBER_PATTERN =
  /\d+(?:\.\d+)?|[零〇一二两三四五六七八九]+点[零〇一二两三四五六七八九]+|[零〇一二两三四五六七八九十百千万亿]+/g;

// 抽出原文里的全部数字，阿拉伯数字与中文数字都认；value 是归一化数值，
// raw 是原文里的字面写法（“三点二”和“3.2”能通过 value 对上）。
export function extractNumbers(text) {
  const out = [];
  for (const m of String(text ?? "").matchAll(NUMBER_PATTERN)) {
    const raw = m[0];
    const value = /\d/.test(raw[0]) ? Number(raw) : parseChineseNumber(raw);
    // “100 万元”里单独命中的“万”是单位后缀，不是数字（纯位值字解析为 0），
    // 但“零/〇”本身是合法的 0，要保留。
    if (value === 0 && /^[百千万亿]+$/.test(raw)) continue;
    out.push({ raw, value, at: m.index });
  }
  return out;
}

// 数字保留率：结果里出现的原文数字个数 / 原文数字个数。
// 口径是逐个数字核对（同值多出现按未消费匹配，避免一个数字替两个），
// 字面写法还在也算保留（如“3.2”原样保留）。这个比值必须是 1。
export function numberRetention(original, rewritten) {
  const origin = extractNumbers(original);
  const result = extractNumbers(rewritten);
  const used = new Set();
  const missing = [];
  let kept = 0;
  for (const o of origin) {
    const surfaceKept = String(rewritten ?? "").includes(o.raw);
    let matchIndex = -1;
    for (let i = 0; i < result.length; i++) {
      if (!used.has(i) && result[i].value === o.value) {
        matchIndex = i;
        break;
      }
    }
    if (surfaceKept || matchIndex !== -1) {
      kept++;
      if (matchIndex !== -1) used.add(matchIndex);
    } else {
      missing.push(o);
    }
  }
  const total = origin.length;
  const rate = total === 0 ? 1 : kept / total;
  return { ok: total === 0 ? true : missing.length === 0, total, kept, missing, rate };
}

// 可用的相似度：集合 Jaccard。空格分隔的拉丁词/数字整词作为一个特征
// （与 jaccard 的口径一致）；没有空格的中文按单字建集合，否则整句只会是
// 一个 token，任何不同写法都直接算 0。阈值 0.25 在这个口径下能把
// “换了个说法的改写”（字面重合约 0.3 以上）和“整段重写”（约 0.2 以下）分开。
function similarityFeatures(text) {
  const feats = new Set();
  for (const tok of String(text ?? "").split(/\s+/).filter(Boolean)) {
    if (/[一-鿿]/.test(tok)) {
      for (const ch of [...tok]) {
        if (/[一-鿿0-9A-Za-z]/.test(ch)) feats.add(ch);
      }
    } else {
      feats.add(tok);
    }
  }
  return feats;
}

// 相似度得分：两个特征集合的 Jaccard
export function similarity(a, b) {
  const sa = similarityFeatures(a);
  const sb = similarityFeatures(b);
  if (!sa.size && !sb.size) return 1;
  let inter = 0;
  for (const f of sa) if (sb.has(f)) inter++;
  return inter / (sa.size + sb.size - inter);
}

// 改动过大校验：score 低于内容类型对应的下限就判 too_different。
// 恰好等于下限算通过（规则写的是“低于”）。
export function similarityGate(original, rewritten, {
  kind = "general",
  minSimilarity,
  similarityFn = similarity,
} = {}) {
  const score = similarityFn(original, rewritten);
  const floor = minSimilarity ?? similarityFloor(kind);
  if (score < floor) {
    return { ok: false, reason: "too_different", score, floor, kind };
  }
  return { ok: true, reason: null, score, floor, kind };
}

// 否定词表：表覆盖得全，否定保留检查才查得出。长词先匹配，避免“没有”被拆成“没”。
export const NEGATION_WORDS = [
  "并不是", "并非是", "并没有", "并没", "并不", "不是", "不会", "不能", "不要",
  "不可", "不许", "不准", "不得", "不该", "不敢", "不愿", "不想",
  "没能", "没有", "没人", "无人", "未曾", "尚未", "未尝", "从未",
  "从来不", "绝不", "决不", "绝无", "毫不", "毫无", "并非", "而非",
  "不予", "不加", "禁止", "严禁", "拒绝", "缺乏", "缺少", "休想",
  "不", "没", "无", "未", "非", "莫", "勿", "别", "甭", "休",
];

// 这些词里的单字不是否定（非常/未来/别人……），匹配前先掩码，避免误报
export const NEGATION_FALSE_FRIENDS = [
  "非常", "非凡", "非洲", "未来", "别人", "区别", "类别", "分别",
  "特别", "无论", "无数", "莫非",
];

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// 找出文本里的否定词命中（最长匹配 + 假朋友掩码）
export function findNegations(text, {
  lexicon = NEGATION_WORDS,
  falseFriends = NEGATION_FALSE_FRIENDS,
} = {}) {
  let masked = String(text ?? "");
  for (const term of falseFriends) {
    masked = masked.split(term).join("〇".repeat([...term].length));
  }
  const words = [...new Set(lexicon)].sort((a, b) => [...b].length - [...a].length);
  const re = new RegExp(words.map(escapeRegExp).join("|"), "g");
  const hits = [];
  let m;
  while ((m = re.exec(masked)) !== null) {
    hits.push({ word: m[0], at: m.index });
    if (re.lastIndex === m.index) re.lastIndex += 1;
  }
  return hits;
}

// 否定保留：原文用到的每个否定词，结果里都还得找得到字面标记。
// 原文有否定而结果把否定改没（哪怕句子仍然通顺、相似度也够），一律退回。
// 这是偏保守的词表核对：同义换词（不能 -> 无法）若没用到表里同一个词也会拦，
// 拦下后走重试/退回原文，方向安全，代价只是放弃这次改写。
export function keepNegation(original, rewritten, options = {}) {
  const originalHits = findNegations(original, options);
  const rewrittenHits = findNegations(rewritten, options);
  const originalWords = [...new Set(originalHits.map((h) => h.word))];
  const rewrittenWords = [...new Set(rewrittenHits.map((h) => h.word))];
  const resultText = String(rewritten ?? "");
  const missing = originalWords.filter((w) => !resultText.includes(w));
  return {
    ok: missing.length === 0,
    missing,
    original: originalWords,
    rewritten: rewrittenWords,
    originalCount: originalHits.length,
    rewrittenCount: rewrittenHits.length,
  };
}

// 三条校验一次性跑完，互不短路：调用方要拿到全部失败项，才能针对性重试。
// failure.category 对齐审核台账的三类问题：
//   numbers   -> lost_information 改丢信息（数字被换成模糊表达是最常见子类）
//   similarity -> over_edited      改动过大
//   negation  -> factual_error     改出事实错误（否定被改没）
export function validateRewrite(original, rewritten, options = {}) {
  const { kind = "general", ...rest } = options;
  const numbers = numberRetention(original, rewritten);
  const similarity = similarityGate(original, rewritten, { kind, ...(rest.similarity ?? {}) });
  const negation = keepNegation(original, rewritten, rest.negation ?? {});
  const checks = { numbers, similarity, negation };
  const failures = [];
  if (!numbers.ok) {
    failures.push({
      check: "numbers",
      reason: "numbers_lost",
      category: "lost_information",
      detail: { missing: numbers.missing.map((n) => n.raw), rate: numbers.rate },
      report: numbers,
    });
  }
  if (!similarity.ok) {
    failures.push({
      check: "similarity",
      reason: "too_different",
      category: "over_edited",
      detail: { score: similarity.score, floor: similarity.floor, kind: similarity.kind },
      report: similarity,
    });
  }
  if (!negation.ok) {
    failures.push({
      check: "negation",
      reason: "negation_dropped",
      category: "factual_error",
      detail: { missing: negation.missing },
      report: negation,
    });
  }
  return { ok: failures.length === 0, checks, failures };
}

// 带校验的改写：先改写，再过三条；不过就用同一个改写函数重试。
// retries 是“重试次数”，默认 2，即首次 + 两次重试共 3 次；
// 两次重试仍不过，退回原文——兜底的代价是放弃这次改写的价值。
// rewrite 形如 (original, attempt) => string，必须是确定性的或自带变化策略。
export function rewriteWithValidation(rewrite, original, options = {}) {
  const {
    retries = 2,
    maxAttempts: explicitMaxAttempts,
    validate = validateRewrite,
    ...gateOptions
  } = options;
  // 默认首次 + 两次重试共 3 次；显式给 maxAttempts 时以它为准（1 表示不重试）
  const attempts = Math.max(1, Number(explicitMaxAttempts ?? retries + 1) || 1);
  const history = [];
  let report = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let candidate;
    try {
      candidate = String(rewrite(original, attempt) ?? "");
    } catch (err) {
      history.push({ attempt, ok: false, error: err?.message ?? String(err) });
      continue;
    }
    report = validate(original, candidate, gateOptions);
    history.push({
      attempt,
      ok: report.ok,
      failures: report.failures.map((f) => f.check),
    });
    if (report.ok) {
      return {
        ok: true,
        text: candidate,
        source: "rewrite",
        attempts: attempt,
        report,
        history,
      };
    }
  }
  return {
    ok: false,
    text: String(original ?? ""),
    source: "original",
    fellBack: true,
    attempts,
    report,
    history,
  };
}
