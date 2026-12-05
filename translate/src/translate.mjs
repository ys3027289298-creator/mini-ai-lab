
// 翻译：语言识别、占位符保护、术语一致、长度预算。
//
// 线上问题：把整段界面文案连同示例数据一起送进翻译模型，模型把价格、数量、
// 变量也当成待翻译文本，按目标语言习惯改写了数字（一千二百 → 一千五百）。
//
// 修复分三处，对应三个结论：
// 1. 标记形态：先用一对私有区字符把「变量 + 数字 + 单位」包成不透明、带编号的
//    标记（\uE0000\uE001），模型看不到里面是什么，也就无从改写；提示里再明确
//    要求原样保留。
// 2. 还原校验：还原前逐个核对标记，数量、编号、开闭字符任一对不上就退回重译；
//    绝不对缺失标记做「静默丢弃」。
// 3. 语序处理：编号由「原文里变量的出现顺序」分配，还原按编号取，不按译文里的
//    出现位置取；目标语言换了语序也不会串位。
//
// 另外提供两阶段（先翻、再按语义回填）的判定：回填成功率 =
// 成功回填的标记数 / 总标记数，低于由「回填错误代价」反推的阈值就退回单阶段。

export const MARKER_OPEN = '\uE000'; // Unicode 私有区，普通文本几乎不会出现
export const MARKER_CLOSE = '\uE001';
export const MARKER_FORM = 'private-use-numbered'; // 结论一：标记形态
export const MARKER_RE = /\uE000(\d+)\uE001/g;

// 单次翻译的默认尝试次数：首次 + 两次重译。两次重译后仍丢标记，说明提示或
// 模型有系统性问题，继续重试只是烧钱，交给上层降级。
export const DEFAULT_MAX_ATTEMPTS = 3;

// 两阶段回填的默认代价：多一次调用记 1 个单位，回填错一个标记的代价记 10 个
// 单位。阈值 = 1 - 额外调用代价 / 回填错误代价 = 0.9（见 backfillThreshold）。
export const EXTRA_CALL_COST = 1;
export const BACKFILL_ERROR_COST = 10;
export const DEFAULT_BACKFILL_THRESHOLD = 0.9;

export function detectLang(text) {
  const s = String(text ?? '');
  if (!s.trim()) return 'unknown';
  const cjk = (s.match(/[一-鿿]/g) ?? []).length;
  const latin = (s.match(/[a-zA-Z]/g) ?? []).length;
  if (cjk === 0 && latin === 0) return 'unknown';
  return cjk > latin ? 'zh' : 'en';
}

// ---------- 标记 ----------

export function markerFor(id) {
  return `${MARKER_OPEN}${id}${MARKER_CLOSE}`;
}

// 单独扫标记：返回出现次数与编号。用于还原前的数量校验。
export function markerIds(text) {
  return [...String(text ?? '').matchAll(MARKER_RE)].map((m) => Number(m[1]));
}

// ---------- 保护：变量 + 数字 ----------

const PLACEHOLDER_SRC = '\\{[^{}]+\\}|%[sd]|%\\{\\w+\\}|\\$\\{\\w+\\}';

// 数字 + 可能紧贴的货币符号/百分号/单位符号。单位只认符号和常见缩写，
// 后面必须是非字母数字，避免把 "1.5 million" 的 million 吞进标记。
const NUM_UNIT = '(?:%|‰|°C|°F|km\\/h|m\\/s|km|kg|mg|g|ms|s|cm|mm|m|KB|MB|GB|TB|Hz|kHz|MHz|GHz)';
const ARABIC_NUMBER_SRC =
  `(?:[¥$€£]\\s*)?(?:\\d{1,3}(?:,\\d{3})+|\\d+(?:\\.\\d+)?)(?:\\s*${NUM_UNIT})?(?![A-Za-z0-9])`;
// 中文数字：至少两个字，或含十百千万亿。单字「一/两」不算，避免把
// 「统一」「一些」里的「一」当成数字。
const CN_NUM_CHARS = '零〇一二三四五六七八九十百千万亿两';
const CN_NUMBER_SRC = `(?:百分之[${CN_NUM_CHARS}]+|[${CN_NUM_CHARS}]+)`;

const TOKEN_RE = new RegExp(
  `(?<ph>${PLACEHOLDER_SRC})|(?<ar>${ARABIC_NUMBER_SRC})|(?<cn>${CN_NUMBER_SRC})`,
  'g',
);
const CN_ONLY_RE = new RegExp(`^(?:百分之)?[${CN_NUM_CHARS}]+$`);

// 中文数字串是否值得保护：「十一」「三百」算数字；单字「一/两」和
// 「一一」「统一」这类口语片段不保护，避免把普通词包成变量。
function isNumericChinese(m) {
  if (!CN_ONLY_RE.test(m)) return false;
  if (m.length >= 3) return true;
  if (m.length === 2) return /[十百千万亿]/.test(m);
  return false;
}

// 保护原文里所有变量和数字，按「出现顺序」编号。返回值形状保持兼容：
// { text, slots }，slots[i] 是第 i 个原样片段，restore 按编号取。
export function protect(text, { protectNumbers = true } = {}) {
  const src = String(text ?? '');
  const slots = [];
  if (!src) return { text: '', slots };

  const out = src.replace(TOKEN_RE, (m, ...rest) => {
    const groups = rest[rest.length - 1] ?? {};
    if (groups.cn && !isNumericChinese(m)) return m; // 不像数字的中文片段不动
    if (!groups.ph && !groups.ar && !groups.cn) return m;
    if (!protectNumbers && (groups.ar || groups.cn)) return m;
    const id = slots.length;
    slots.push(m);
    return markerFor(id);
  });
  return { text: out, slots };
}

// 按编号还原。编号来自原文出现顺序，所以译文里的标记换了位置也不会串。
// 未知编号原样保留，绝不静默吞掉。
export function restore(text, slots) {
  return String(text ?? '').replace(MARKER_RE, (m, i) => slots?.[Number(i)] ?? m);
}

// 还原前校验：数量、编号、开闭字符都要对得上。任何一项不等于 slots.length
// 都视为需要重译。
export function inspectMarkers(text, slots) {
  const s = String(text ?? '');
  const expected = Array.isArray(slots) ? slots.length : 0;
  const ids = markerIds(s);
  const openCount = countOf(s, MARKER_OPEN);
  const closeCount = countOf(s, MARKER_CLOSE);

  const seen = new Map();
  for (const id of ids) seen.set(id, (seen.get(id) ?? 0) + 1);

  const missing = [];
  const duplicated = [];
  const unexpected = [];
  for (let i = 0; i < expected; i += 1) {
    if (!seen.has(i)) missing.push(i);
  }
  for (const [id, n] of seen) {
    if (n > 1) duplicated.push(id);
    if (id >= expected) unexpected.push(id);
  }

  let reason = null;
  if (openCount !== expected || closeCount !== expected || ids.length !== expected) {
    reason = 'count_mismatch';
  } else if (missing.length) {
    reason = 'missing';
  } else if (duplicated.length) {
    reason = 'duplicated';
  } else if (unexpected.length) {
    reason = 'unexpected';
  }

  return {
    ok: reason === null,
    expected,
    count: ids.length,
    openCount,
    closeCount,
    ids,
    missing,
    duplicated: [...duplicated].sort((a, b) => a - b),
    unexpected: [...unexpected].sort((a, b) => a - b),
    reason,
  };
}

function countOf(text, token) {
  let n = 0;
  for (let i = text.indexOf(token); i >= 0; i = text.indexOf(token, i + token.length)) n += 1;
  return n;
}

// 校验 + 还原一体：不通过时也返回可读文本（缺的标记保持原样），由调用方决定
// 重译还是降级——不在这里把缺失标记悄悄抹掉。
export function restoreChecked(text, slots) {
  const check = inspectMarkers(text, slots);
  return { ...check, text: restore(text, slots) };
}

// ---------- 提示：明确要求保留标记 ----------

const LANG_LABELS = { zh: '中文', en: '英文', ja: '日文', ko: '韩文', fr: '法文', de: '德文', es: '西班牙文' };

export function buildTranslationPrompt(protectedText, { target = 'en', total = markerIds(protectedText).length } = {}) {
  const lang = LANG_LABELS[target] ?? String(target);
  return [
    `把下面的文本翻译成${lang}。`,
    `文本里形如 ${MARKER_OPEN}0${MARKER_CLOSE}、${MARKER_OPEN}1${MARKER_CLOSE} 的片段是占位标记，共 ${total} 个。`,
    '这些标记代表变量或数字，不是正文：必须原样保留，编号和数量都不能变。',
    '不要翻译、删除、改写、合并、拆分标记，也不要用文字替代；目标语言语序可以调整，但每个标记必须且只能出现一次。',
    '',
    protectedText,
  ].join('\n');
}

function readTranslated(result) {
  if (typeof result === 'string') return result;
  if (result && typeof result.text === 'string') return result.text;
  return null;
}

// 带保护地翻译：保护 → 翻译 → 校验 → 通过则按编号还原；数量不一致就重译，
// 最多 maxAttempts 次。全部失败时 ok=false、translated=null（不返回半成品）。
export async function translateWithMarkers(src, translateFn, {
  target = 'en',
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  promptBuilder = buildTranslationPrompt,
} = {}) {
  if (typeof translateFn !== 'function') throw new Error('translateFn must be a function');
  const attemptsLimit = Math.max(1, Number(maxAttempts) || 1);
  const protectedText = protect(src);
  const errors = [];
  let last = null;

  for (let attempt = 1; attempt <= attemptsLimit; attempt += 1) {
    const prompt = promptBuilder(protectedText.text, {
      target,
      total: protectedText.slots.length,
      attempt,
    });
    let raw = null;
    try {
      raw = readTranslated(await translateFn(protectedText.text, {
        target,
        prompt,
        attempt,
        total: protectedText.slots.length,
      }));
    } catch (err) {
      errors.push({ attempt, reason: 'translator_error', message: err?.message ?? String(err) });
      continue;
    }
    if (raw === null) {
      errors.push({ attempt, reason: 'empty_result' });
      continue;
    }
    last = raw;
    const check = inspectMarkers(raw, protectedText.slots);
    if (check.ok) {
      return {
        ok: true,
        text: restore(raw, protectedText.slots),
        raw,
        slots: protectedText.slots,
        attempts: attempt,
        errors,
      };
    }
    errors.push({ attempt, ...check, reason: check.reason ?? 'marker_check_failed' });
  }

  return {
    ok: false,
    text: null, // 宁可不出译文，也不把缺标记的半成品交给界面
    raw: last,
    slots: protectedText.slots,
    attempts: attemptsLimit,
    errors,
    reason: errors.at(-1)?.reason ?? 'no_attempt',
  };
}

// ---------- 两阶段：翻译 + 语义回填 ----------

// 回填成功率 = 成功回填的标记数 / 总标记数。没有标记时视为 1（无需回填）。
export function backfillSuccessRate(backfilled, total) {
  let n = backfilled;
  let d = total;
  if (backfilled && typeof backfilled === 'object') {
    n = backfilled.backfilled;
    d = backfilled.total;
  }
  const totalN = Number(d);
  if (!Number.isFinite(totalN) || totalN <= 0) return 1;
  const ok = Math.max(0, Math.min(totalN, Number(n) || 0));
  return ok / totalN;
}

// 判定两阶段是否划算：两阶段的额外成本是一次调用，风险是回填失败造成错译。
// 要求 (1 - p) * 错误代价 <= 额外调用代价，即 p >= 1 - 调用代价 / 错误代价。
export function backfillThreshold({
  extraCallCost = EXTRA_CALL_COST,
  backfillErrorCost = BACKFILL_ERROR_COST,
} = {}) {
  const extra = Math.max(0, Number(extraCallCost) || 0);
  const error = Number(backfillErrorCost);
  if (!Number.isFinite(error) || error <= 0) return 0; // 回填错误不要钱，两阶段随便用
  return Math.max(0, Math.min(1, 1 - extra / error));
}

export function shouldUseTwoStage(rate, costs = {}) {
  const threshold = backfillThreshold(costs);
  const r = Number(rate);
  const p = Number.isFinite(r) ? Math.max(0, Math.min(1, r)) : 0;
  return {
    useTwoStage: p >= threshold,
    rate: p,
    threshold,
    reason: p >= threshold ? 'backfill_reliable' : 'fallback_single_stage',
  };
}

// 从回填后的文本直接算：成功回填的标记数 / 总标记数。
export function assessBackfill(text, slots, costs = {}) {
  const check = inspectMarkers(text, slots);
  const missing = check.missing.length;
  const total = check.expected;
  const rate = total === 0 ? 1 : (total - missing) / total;
  return { ...check, successRate: rate, ...shouldUseTwoStage(rate, costs) };
}

// ---------- 两种做法的成本 / 质量对照 ----------

export const STRATEGY_MARKER = 'markerProtection';
export const STRATEGY_EXTRACT = 'extractVariables';

// rows: [{ name, calls, quality }]。默认先质量降序，再调用次数升序；
// prefer='cost' 时反过来先看成本。name 只用于稳定破平。
export function compareTranslationStrategies(rows, { prefer = 'quality' } = {}) {
  const list = (Array.isArray(rows) ? rows : []).map((r, i) => ({
    name: r?.name ?? `strategy:${i}`,
    calls: Number(r?.calls) || 0,
    quality: Number(r?.quality) || 0,
    order: i,
  }));
  const ranked = [...list].sort((a, b) => {
    if (prefer === 'cost' && a.calls !== b.calls) return a.calls - b.calls;
    if (b.quality !== a.quality) return b.quality - a.quality;
    if (a.calls !== b.calls) return a.calls - b.calls;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : a.order - b.order;
  });
  return { rows: list, ranking: ranked, selected: ranked[0] ?? null };
}

// ---------- 既有能力 ----------

// 术语：同一术语在同一批里必须译成同一个词，否则读起来像两个人翻的
export function glossaryCheck(pairs, terms) {
  // 只管一件事：出现了术语的译文里，必须包含规定的译法。
  // 不要先按上一次的译法去重，否则第一次译错了反而不报。
  const bad = [];
  for (const [src, dst] of pairs) {
    for (const t of terms) {
      if (!src.includes(t.from)) continue;
      if (!dst.includes(t.to)) bad.push({ term: t.from, expected: t.to, got: dst });
    }
  }
  return bad;
}

// 长度预算：译文比原文长太多会撑破界面，要能提前发现
export function lengthRatio(src, dst, { maxRatio = 1.6 } = {}) {
  const a = String(src ?? '').length;
  const b = String(dst ?? '').length;
  if (a === 0) return { ratio: 0, overBudget: false };
  const ratio = b / a;
  return { ratio, overBudget: ratio > maxRatio };
}
