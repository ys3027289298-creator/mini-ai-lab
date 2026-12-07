
// simplify：技术文档简化流水线的确定性内核。
//
// 一次可读性复盘发现：只盯平均句长、生僻词占比两个除法指标，指标改善后人反而更难懂。
// 三个根因都指向「简化是信息重排，不是变短」：
//   1. 切长句时把因果/转折连接词拆丢了（因为 A 所以 B → A。B）；
//   2. 把在后文反复被引用的约束性术语（幂等）换成大白话，丢掉了术语作为约束的性质；
//   3. 结论和细节被拉平，读者看不出重点——分级必须在生成时定（每段第一句是结论）。
// 本模块把这三条判据做成可测的确定性函数；全部纯函数、无随机、无时钟，
// 同一份文档重放两次结果逐字节一致。

// ---------------------------------------------------------------------------
// 基础切分与计数
// ---------------------------------------------------------------------------

// 按句末标点切句，保留句末标点。中文句末标点直接切；英文句点只在后面不是
// 字母/数字时切（避免把 rollback.mjs、3.14、v2.0 误切成两句）；省略号整体切。
export function splitIntoSentences(text) {
  const s = String(text ?? "");
  const out = [];
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    let end = -1;
    if (ch === "。" || ch === "！" || ch === "？" || ch === "!" || ch === "?") {
      end = i + 1;
    } else if (ch === "…") {
      let j = i;
      while (j < s.length && s[j] === "…") j++;
      end = j;
      i = j - 1;
    } else if (ch === ".") {
      const next = s[i + 1] ?? "";
      if (!/[A-Za-z0-9]/.test(next)) end = i + 1;
    }
    if (end >= 0) {
      out.push(s.slice(start, end));
      start = end;
    }
  }
  if (start < s.length && /\S/.test(s.slice(start))) out.push(s.slice(start));
  return out.filter((x) => x && /\S/.test(x));
}

// 指标用句数：去掉空白片段后计数。
export function countSentences(text) {
  return splitIntoSentences(text).filter((s) => /\S/.test(s)).length;
}

// 总字数：按 Unicode 码点计非空白字符（汉字、标点、字母、数字各计 1）。
// 平均句长 = 总字数 / 句数（题面给定的除法，不做别的口径替换）。
export function countChars(text) {
  return Array.from(String(text ?? "")).filter((ch) => !/\s/u.test(ch)).length;
}

// ---------------------------------------------------------------------------
// 连接词：词表、位置分析、切分位置判据
// ---------------------------------------------------------------------------

// 连接词按关系分组。多字词全局最长匹配；单字词只在从句首位置认，避免误伤
// 「但是」里的「但」、「和平」里的「和」这类内部出现。
export const CONNECTIVE_GROUPS = {
  causal: {
    label: "因果",
    words: ["之所以", "是因为", "因为", "由于", "因此", "因而", "所以", "故而", "于是", "以致", "以至于", "导致", "结果"],
  },
  turn: {
    label: "转折",
    words: ["虽然", "尽管", "但是", "然而", "可是", "不过", "可是", "却", "但"],
  },
  condition: {
    label: "条件",
    words: ["如果", "假如", "假使", "假设", "要是", "倘若", "只要", "只有", "除非", "无论", "不管", "不论", "即使", "即便", "万一"],
  },
  progression: {
    label: "递进",
    words: ["不仅", "不但", "不光", "而且", "并且", "甚至", "乃至", "况且", "何况", "此外", "另外", "进而"],
  },
  coordination: {
    label: "并列",
    words: ["一方面", "另一方面", "同时", "以及"],
  },
  purpose: {
    label: "目的",
    words: ["为了", "为的是", "以便", "以免", "免得"],
  },
  sequence: {
    label: "承接",
    words: ["首先", "其次", "然后", "接着", "随后", "之后", "后来", "最后"],
  },
  // 依附性接续：引导的是谓语级补充/并列成分，不能在它们之前下刀把成分切成残句。
  continuation: {
    label: "接续",
    words: ["而不是", "而是", "直到", "以及", "或者", "还是", "乃至"],
  },
};

// 成对关系：前项（引导从句）→ 后项（引出主句）。切分若落在一对连接词之间，
// 就把因果/转折等关系拆到了两句，下游逐句改写时连接词最容易被当冗余删掉。
export const CONNECTIVE_PAIRS = [
  { relation: "causal", openers: ["因为", "由于", "之所以", "是因为"], partners: ["所以", "因此", "因而", "故而", "于是", "结果", "以致", "导致"] },
  { relation: "turn", openers: ["虽然", "尽管"], partners: ["但是", "然而", "可是", "不过", "却", "但"] },
  { relation: "condition", openers: ["如果", "假如", "假使", "假设", "要是", "倘若", "只要", "只有", "除非", "无论", "不管", "不论", "即使", "即便", "万一"], partners: ["那么", "就", "便", "才"] },
  { relation: "progression", openers: ["不仅", "不但", "不光"], partners: ["而且", "并且", "进而", "甚至", "还", "也"] },
  { relation: "purpose", openers: ["为了", "为的是"], partners: ["以便", "以免", "免得"] },
];

// 句首/从句首出现时起「承接上文」作用的后项连接词：允许在它们之前下刀，
// 但切完后该词必须原样成为新句首（marker carry），关系不能丢。
export const LINKER_HEAD_WORDS = new Set([
  "所以", "因此", "因而", "故而", "于是", "但是", "然而", "可是", "不过", "却", "但",
  "而且", "并且", "此外", "另外", "进而", "然后", "接着", "随后", "那么", "否则", "不然",
]);

// 依附性接续词：它们引出的是谓语级补充/并列/时间延续，缺少独立主语，
// 在逻辑优先策略下禁止在其之前下刀（否则产出「而不是……。」「直到……。」式残句）。
export const DEPENDENT_HEAD_WORDS = new Set([
  "而不是", "而是", "直到", "以及", "或者", "还是", "乃至",
  "并", "也", "还", "才", "就", "便", "和", "与", "跟",
]);

const SINGLE_CHAR_CLAUSE_INITIAL = new Set(["但", "却", "就", "便", "才", "也", "还", "并", "和", "与", "跟"]);

function escapeRegExp(word) {
  return word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const OPEN_BRACKETS = new Set(["（", "(", "【", "[", "「", "『", "〈", "《", "“", "‘"]);
const CLOSE_OF = { "）": "（", ")": "(", "】": "【", "]": "[", "」": "「", "』": "『", "〉": "〈", "》": "《", "”": "“", "’": "‘" };
const SEP_CHARS = new Set(["，", ",", "；", ";"]);

// 把句子切成从句片段，记录每个片段在原句中的偏移与分隔标点位置。
// 只在逗号/分号处切；括号（含术语注释）与反引号代码跨度内的标点不是切点，
// 否则会把「幂等（同样的请求发多次，结果都一样）」这类注释从中间切断。
export function clauseSpans(sentence) {
  const s = String(sentence ?? "");
  const sepIndices = [];
  const stack = [];
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "`") { inCode = !inCode; continue; }
    if (inCode) continue;
    if (OPEN_BRACKETS.has(ch)) { stack.push(ch); continue; }
    if (CLOSE_OF[ch] && stack[stack.length - 1] === CLOSE_OF[ch]) { stack.pop(); continue; }
    if (SEP_CHARS.has(ch) && stack.length === 0) sepIndices.push(i);
  }
  const spans = [];
  let last = 0;
  for (const idx of sepIndices) {
    spans.push({ index: spans.length, text: s.slice(last, idx), start: last, end: idx, sep: s[idx], sepIndex: idx, sepEnd: idx + 1 });
    last = idx + 1;
  }
  spans.push({ index: spans.length, text: s.slice(last), start: last, end: s.length, sep: "", sepIndex: -1, sepEnd: -1 });
  return spans;
}

function pairRoleOf(word) {
  for (const pair of CONNECTIVE_PAIRS) {
    if (pair.openers.includes(word)) return { role: "opener", relation: pair.relation, pair };
    if (pair.partners.includes(word)) return { role: "partner", relation: pair.relation, pair };
  }
  return null;
}

// 找出句中全部连接词及其位置。返回按起点排序的命中：
// { word, relation, start, end, clauseIndex, clauseStart, posInClause, atClauseStart, pairRole }
export function findConnectives(sentence, { groups = CONNECTIVE_GROUPS } = {}) {
  const s = String(sentence ?? "");
  const spans = clauseSpans(s);
  const hits = [];
  const occupied = new Array(s.length).fill(false);

  const multi = Object.entries(groups)
    .flatMap(([relation, g]) => g.words.map((word) => ({ word, relation })))
    .filter((x) => x.word.length >= 2)
    .sort((a, b) => b.word.length - a.word.length);

  const markRange = (start, end) => { for (let i = start; i < end && i < occupied.length; i++) occupied[i] = true; };
  const overlap = (start, end) => { for (let i = start; i < end && i < occupied.length; i++) if (occupied[i]) return true; return false; };

  for (const { word, relation } of multi) {
    let from = 0;
    let idx;
    while ((idx = s.indexOf(word, from)) !== -1) {
      const end = idx + word.length;
      if (!overlap(idx, end)) {
        hits.push({ word, relation, start: idx, end });
        markRange(idx, end);
      }
      from = end;
    }
  }

  // 单字连接词：只在从句首（跳过空白）认。
  for (const span of spans) {
    const lead = /^\s*/.exec(span.text)[0].length;
    const pos = span.start + lead;
    const ch = s[pos];
    if (ch && SINGLE_CHAR_CLAUSE_INITIAL.has(ch) && !overlap(pos, pos + 1)) {
      hits.push({ word: ch, relation: "turn-or-condition", start: pos, end: pos + 1 });
      markRange(pos, pos + 1);
    }
  }

  for (const h of hits) {
    const span = spans.find((sp) => h.start >= sp.start && h.start <= sp.end) ?? spans[spans.length - 1];
    h.clauseIndex = span.index;
    h.clauseStart = span.start;
    h.posInClause = h.start - span.start;
    h.atClauseStart = h.posInClause === /^\s*/.exec(span.text)[0].length;
    const pr = pairRoleOf(h.word);
    h.pairRole = pr ? pr.role : null;
    h.pairRelation = pr ? pr.relation : null;
  }
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  return hits;
}

// 位置判据的核心：给定原句和一个候选切点（分隔标点的下标 cutIndex，
// 切点后的新句首从 cutIndex+1 开始），判断这个切点是否「落在连接词之前」
// 并破坏成对关系。返回结构化裁决，供切分器与审计共用。
//
// 判据口径（题面：切分位置不能落在连接词之前，用连接词在句中的位置判断）：
//   - 切点切进连接词内部 → 违规 cut-inside-connective；
//   - 切点右侧紧邻一个连接词（该词成为新句首），且它是某对关系的后项、
//     同句左侧已有配对前项 → 违规 split-paired-connective（因为 A｜所以 B
//     正是这种断口，下游改写会把两个标记都丢掉）；
//   - 切点右侧紧邻连接词但没有配对前项 → 合规，连接词以新句首位置被携带
//     （carried），例如「请求超时，所以重试」切成「请求超时。所以重试。」；
//   - 切点旁边没有连接词 → 合规。
export function judgeCut(sentence, cutIndex, { connectives = null } = {}) {
  const s = String(sentence ?? "");
  const hits = connectives ?? findConnectives(s);
  const rightStart = cutIndex + 1;
  const violations = [];
  let carried = null;

  for (const c of hits) {
    if (cutIndex >= c.start && cutIndex < c.end) {
      violations.push({ kind: "cut-inside-connective", word: c.word, start: c.start });
    }
  }

  // 右侧第一个非空白字符位置
  let p = rightStart;
  while (p < s.length && /\s/.test(s[p])) p++;
  const head = hits.find((c) => c.start === p && c.atClauseStart);
  if (head) {
    carried = head.word;
    if (head.pairRole === "partner") {
      const hasOpener = hits.some((c) => c.pairRole === "opener" && c.pairRelation === head.pairRelation && c.end <= cutIndex + 1);
      if (hasOpener) {
        violations.push({
          kind: "split-paired-connective",
          partner: head.word,
          relation: head.pairRelation,
          opener: hits.find((c) => c.pairRole === "opener" && c.pairRelation === head.pairRelation)?.word ?? null,
          cutIndex,
          connectiveStart: head.start,
        });
      } else if (DEPENDENT_HEAD_WORDS.has(head.word)) {
        violations.push({ kind: "cut-before-dependent", word: head.word, cutIndex, connectiveStart: head.start });
      }
    } else if (DEPENDENT_HEAD_WORDS.has(head.word)) {
      violations.push({ kind: "cut-before-dependent", word: head.word, cutIndex, connectiveStart: head.start });
    }
  }
  return { ok: violations.length === 0, violations, carried };
}

// 连接词层面的切分审计走两条权威路径：
//   - 切点是否合规：splitLongDetailed() 返回的 cuts[].violations（位置判据）；
//   - 词形是否保留：下面的 connectiveRetention()（多重集口径）。
// 配对关系是否被切断由 planSentenceSplits 的 keptPairs 与 cuts 违规直接给出，
// 不再对切后句子做脆弱的文本对齐猜测。

// 连接词保留率（多重集口径）：原文每个连接词词形的出现次数，输出中保留了多少。
export function connectiveRetention(original, simplified) {
  const a = String(original ?? "");
  const b = String(simplified ?? "");
  const words = new Set(findConnectives(a).map((h) => h.word));
  let total = 0;
  let retained = 0;
  const missing = [];
  for (const w of words) {
    const before = countOccurrences(a, w);
    const after = countOccurrences(b, w);
    total += before;
    retained += Math.min(before, after);
    if (after < before) missing.push({ word: w, before, after });
  }
  return { rate: total ? retained / total : 1, total, retained, missing };
}

// ---------------------------------------------------------------------------
// 切长句：旧贪心实现（原样保留，用于复现事故与对照）+ 连接词位置感知的新实现
// ---------------------------------------------------------------------------

// 旧实现：在逗号处断开，断点随贪心装箱自然产生。不看连接词位置，
// 可能在「因为 A，所以 B」的配对断口下刀。保留它是为了让事故可复现、路线可对照。
export function splitLongLegacy(text, { maxLen = 40 } = {}) {
  const sents = String(text ?? "").split(/(?<=[。！？.!?])/).filter(Boolean);
  const out = [];
  for (const s of sents) {
    if (s.length <= maxLen) { out.push(s); continue; }
    const parts = s.split(/[，,]/);
    let buf = "";
    for (const p of parts) {
      if ((buf + p).length > maxLen && buf) { out.push(buf.replace(/^[，,]/, "") + "。"); buf = p; }
      else buf += (buf ? "，" : "") + p;
    }
    if (buf) out.push(buf);
  }
  return out;
}

// 连接词位置感知的切分计划：返回每个输出句与全部切点裁决。
// policy:
//   "logic"（默认）——配对连接词之间不下刀，宁可句子超长也保住关系；
//                     非配对的句首连接词允许携带断句。
//   "length"       ——纯长度贪心（等价旧算法的装箱节奏，但走统一计划结构）。
export function planSentenceSplits(sentence, { maxLen = 40, policy = "logic" } = {}) {
  const s = String(sentence ?? "");
  const connectives = findConnectives(s);
  const spans = clauseSpans(s);
  const cuts = [];
  const sentences = [];
  const warnings = [];

  if (s.length <= maxLen) {
    return { sentences: [s], cuts, connectives, warnings, keptPairs: [] };
  }

  let buf = "";
  let bufClauseCount = 0;
  const keptPairs = [];

  const flush = (reason) => {
    sentences.push(buf + "。");
    cuts.push({ type: "flush", reason, text: buf });
    buf = "";
    bufClauseCount = 0;
  };

  for (let i = 0; i < spans.length; i++) {
    const clause = spans[i];
    const p = clause.text;
    const wouldOverflow = (buf + p).length > maxLen && buf;

    if (wouldOverflow && i > 0) {
      // 候选切点在第 i-1 个从句的分隔标点处
      const boundarySep = spans[i - 1].sepIndex;
      const verdict = judgeCut(s, boundarySep, { connectives });
      const blocking = verdict.violations.find(
        (v) => v.kind === "split-paired-connective" || v.kind === "cut-before-dependent"
      );

      if (policy === "logic" && blocking) {
        // 位置判据禁止在连接词之前下刀：配对关系整组保留、依附从句不切成残句，
        // 代价是输出句可能超过 maxLen（保住逻辑会拉长句子，这是题面明说的取舍）。
        keptPairs.push({ ...blocking, decision: "keep-together" });
        warnings.push(`connective-unit-kept:${blocking.kind}:${blocking.partner ?? blocking.word}`);
      } else {
        cuts.push({
          type: "cut",
          at: boundarySep,
          cutOffset: clause.start,
          beforeClause: i - 1,
          afterClause: i,
          carried: verdict.carried,
          violations: verdict.violations,
          decision: "flush",
        });
        flush(verdict.carried ? `carry-connective:${verdict.carried}` : "length");
      }
    }

    buf += (buf ? "，" : "") + p;
    bufClauseCount++;
  }
  if (buf) sentences.push(buf);

  return { sentences, cuts: cuts.filter((c) => c.type === "cut"), allFlushes: cuts, connectives, warnings, keptPairs };
}

// 简化模块的主切分 API（签名与旧版兼容，返回 string[]）。
// 与旧版的区别：默认按连接词位置判据选择切点，保住逻辑关系；
// 无连接词的普通并列句装箱结果与旧贪心一致（既有测试不受影响）。
export function splitLong(text, options = {}) {
  const { maxLen = 40, policy = "logic" } = options;
  const out = [];
  for (const s of splitIntoSentences(text)) {
    if (s.length <= maxLen) { out.push(s); continue; }
    const plan = planSentenceSplits(s, { maxLen, policy });
    out.push(...plan.sentences);
  }
  return out;
}

// 详细版：带切点裁决与连接词位置，供评估/核验/前端留痕使用。
export function splitLongDetailed(text, options = {}) {
  const { maxLen = 40, policy = "logic" } = options;
  const sentences = [];
  const cuts = [];
  const connectives = [];
  const warnings = [];
  const keptPairs = [];
  for (const s of splitIntoSentences(text)) {
    if (s.length <= maxLen) { sentences.push(s); continue; }
    const plan = planSentenceSplits(s, { maxLen, policy });
    sentences.push(...plan.sentences);
    cuts.push(...plan.cuts);
    connectives.push(...plan.connectives);
    warnings.push(...plan.warnings);
    keptPairs.push(...plan.keptPairs);
  }
  return { sentences, cuts, connectives, warnings, keptPairs, policy };
}

// ---------------------------------------------------------------------------
// 术语：全文出现次数决定「可解释替换」还是「约束性保留」
// ---------------------------------------------------------------------------

export function countOccurrences(text, term) {
  if (!term) return 0;
  return String(text ?? "").split(term).length - 1;
}

export function findTermUses(text, term) {
  const s = String(text ?? "");
  const uses = [];
  let i = s.indexOf(term);
  while (i !== -1) {
    uses.push({ index: i, end: i + term.length });
    i = s.indexOf(term, i + term.length);
  }
  return uses;
}

// 术语分两类（题面判据：这个词在全文出现的次数）：
//   count === 0            → absent，本文没出现，不动；
//   1 <= count < protectAt→ replace：只出现一次、只作解释，可换成通俗说法；
//   count >= protectAt     → protect：在后文被反复引用，是约束条件/概念锚点，
//                            不能替换；最多在首次出现处加一次通俗注释。
export function classifyTerms(text, table, { protectAt = 2 } = {}) {
  const full = String(text ?? "");
  return Object.entries(table ?? {}).map(([from, to]) => {
    const count = countOccurrences(full, from);
    let action = "absent";
    let reason = "not-present";
    if (count >= protectAt) { action = "protect"; reason = `全文出现 ${count} 次（≥${protectAt}），被后文引用，属约束性术语`; }
    else if (count === 1) { action = "replace"; reason = `全文仅出现 ${count} 次，只作解释，可换通俗说法`; }
    return { from, to, count, action, reason };
  });
}

// 旧术语替换：表里所有词无差别全换（事故二的旧行为，保留用于对照）。
export function replaceTermsLegacy(text, table) {
  let s = String(text ?? "");
  const used = [];
  for (const [from, to] of Object.entries(table ?? {})) {
    if (s.includes(from)) {
      s = s.split(from).join(to);
      used.push(from);
    }
  }
  return { text: s, used };
}

// 把一份已分类的术语计划应用到文本片段上。pipeline 会对每个文档块（标题/段落）
// 分别调用，并共享同一个 alreadyGlossed 集合，保证被保护术语的通俗注全文只加一次、
// 且只加在正文片段（标题片段调用时传 glossProtected:false）。
export function applyTermPlan(source, plan, { glossProtected = false, alreadyGlossed = null } = {}) {
  let s = String(source ?? "");
  const glossedSet = alreadyGlossed ?? new Set();
  const used = [];
  const replaced = [];
  const protectedTerms = [];
  const glossed = [];

  // 可替换项按词长降序处理，避免长短语被子串替换牵连。
  const replaceable = (plan ?? []).filter((t) => t.action === "replace").sort((a, b) => b.from.length - a.from.length);
  for (const t of replaceable) {
    if (s.includes(t.from)) {
      s = s.split(t.from).join(t.to);
      used.push(t.from);
      replaced.push({ from: t.from, to: t.to, count: t.count });
    }
  }

  for (const t of (plan ?? []).filter((x) => x.action === "protect")) {
    protectedTerms.push({ from: t.from, to: t.to, count: t.count, reason: t.reason });
    if (glossProtected && t.to && !glossedSet.has(t.from) && !s.includes(`${t.from}（${t.to}）`)) {
      const use = findTermUses(s, t.from)[0];
      if (use) {
        s = s.slice(0, use.end) + `（${t.to}）` + s.slice(use.end);
        glossedSet.add(t.from);
        glossed.push({ from: t.from, gloss: t.to, at: use.end });
      }
    }
  }

  return { text: s, used, replaced, protected: protectedTerms, glossed };
}

// 频率感知的术语政策。默认 reuseAware=true：只替换单现术语，保护复用术语；
// glossProtected=true 时给被保护术语在首次出现处加一次性通俗注（不替换词本身）。
// 返回形状兼容旧 replaceTerms 的 { text, used }，并附带分类与保护台账。
export function replaceTerms(text, table, options = {}) {
  const { reuseAware = true, protectAt = 2, context = null, glossProtected = false } = options;
  const source = String(text ?? "");
  const full = context == null ? source : String(context);
  const plan = classifyTerms(full, table, { protectAt });

  if (!reuseAware) {
    const legacy = replaceTermsLegacy(source, table);
    return { ...legacy, replaced: legacy.used, protected: [], glossed: [], plan };
  }

  const applied = applyTermPlan(source, plan, { glossProtected });
  return { ...applied, plan };
}

// 术语引用完整性：被保护术语在简化后必须保留全部出现次数（精度不丢）。
export function auditTermIntegrity(original, simplified, plan) {
  const rows = (plan ?? classifyTerms(original, null)).filter((t) => t.action === "protect").map((t) => {
    const before = t.count ?? countOccurrences(original, t.from);
    const after = countOccurrences(String(simplified ?? ""), t.from);
    return { from: t.from, before, after, ok: after >= before };
  });
  return { ok: rows.every((r) => r.ok), rows };
}

// ---------------------------------------------------------------------------
// 分级：生成时定角色，每段第一句是结论，后面是支撑
// ---------------------------------------------------------------------------

// 把一段（字符串或 { conclusion, details/supports }）结构化为带角色的块。
// 这是生成时的布局构造器：结论永远在第一位，支撑按原序在后，
// 不提供「先细节后结论」的构造路径——事后调整无法恢复生成时的重点判断。
export function structureParagraph(input, { id = null } = {}) {
  let conclusionText = "";
  let supportTexts = [];
  if (typeof input === "string") {
    const sents = splitIntoSentences(input).map((x) => x.trim()).filter(Boolean);
    conclusionText = sents[0] ?? "";
    supportTexts = sents.slice(1);
  } else if (input && typeof input === "object") {
    conclusionText = String(input.conclusion ?? input.summary ?? "");
    supportTexts = (input.details ?? input.supports ?? []).map((x) => (typeof x === "string" ? x : x.text));
  }
  const conclusion = { role: "conclusion", text: conclusionText };
  const supports = supportTexts
    .filter((t) => String(t ?? "").trim())
    .map((text, index) => ({ role: "support", index, text: String(text) }));
  return { id, conclusion, supports, blocks: [conclusion, ...supports] };
}

// 文档块解析：空行分段；Markdown 标题识别为 heading 块，其余为段落。
export function parseDocumentBlocks(text) {
  const raw = String(text ?? "");
  return raw.split(/\r?\n[ \t]*\r?\n/).map((chunk, i) => {
    const body = chunk.trim();
    if (!body) return null;
    const heading = /^(#{1,6})\s+(.+)$/.exec(body);
    if (heading && !body.includes("\n")) {
      return { index: i, kind: "heading", level: heading[1].length, text: heading[2].trim(), raw: body };
    }
    return { index: i, kind: "paragraph", text: body.replace(/\r?\n/g, ""), raw: body };
  }).filter(Boolean);
}

// 全文分级：每个段落独立产出「结论 + 支撑」结构。
export function hierarchizeDocument(text) {
  const blocks = parseDocumentBlocks(text);
  const paragraphs = [];
  const headings = [];
  for (const b of blocks) {
    if (b.kind === "heading") { headings.push({ ...b }); continue; }
    paragraphs.push(structureParagraph(b.text, { id: `p${paragraphs.length}` }));
  }
  return { blocks, paragraphs, headings };
}

// 分级合规审计：每段恰好一个结论块且位于 blocks[0]、非空；其余都是支撑。
export function auditHierarchy(hierarchy) {
  const violations = [];
  hierarchy.paragraphs.forEach((p, i) => {
    if (!p.conclusion.text.trim()) violations.push({ paragraph: i, reason: "empty-conclusion" });
    if (p.blocks[0]?.role !== "conclusion") violations.push({ paragraph: i, reason: "conclusion-not-first" });
    if (p.supports.some((s) => !s.text.trim())) violations.push({ paragraph: i, reason: "empty-support" });
  });
  const coverage = hierarchy.paragraphs.length
    ? hierarchy.paragraphs.filter((p) => p.blocks[0]?.role === "conclusion" && p.conclusion.text.trim()).length / hierarchy.paragraphs.length
    : 1;
  return { ok: violations.length === 0, violations, paragraphCount: hierarchy.paragraphs.length, conclusionCoverage: coverage };
}

// 渲染回纯文本（结论句在前、支撑句按序在后），句子自带句末标点时直接相接。
export function renderHierarchyText(hierarchy, { markdown = true } = {}) {
  const parts = [];
  let pIndex = 0;
  for (const b of hierarchy.blocks) {
    if (b.kind === "heading") {
      parts.push(markdown ? `${"#".repeat(b.level)} ${b.text}` : b.text);
    } else {
      const p = hierarchy.paragraphs[pIndex++];
      parts.push(p.blocks.map((blk) => blk.text).join(""));
    }
  }
  return parts.join("\n\n");
}

// 前端按接口读回来渲染的载荷：服务端写库前生成，前端只负责按角色排版。
export function toFrontendPayload(docId, hierarchy, metrics = null) {
  return {
    docId: String(docId ?? ""),
    schema: "simplified-doc/v1",
    paragraphs: hierarchy.paragraphs.map((p) => ({
      id: p.id,
      conclusion: p.conclusion.text,
      supports: p.supports.map((s) => s.text),
    })),
    headings: hierarchy.headings.map((h) => ({ level: h.level, text: h.text })),
    metrics,
  };
}

// 旧分级 API（保持原行为）：只取全文第一句当结论，其余全部是细节——
// 这正是「结论和细节拉平」的旧做法：没有段落级、没有生成时角色。
export function outline(text) {
  const sents = String(text ?? "").split(/(?<=[。！？])/).filter(Boolean);
  return { summary: sents[0] ?? "", details: sents.slice(1) };
}

// ---------------------------------------------------------------------------
// 数字保留（既有 API，保持不变）
// ---------------------------------------------------------------------------

export function keepNumbers(original, simplified) {
  const a = String(original ?? "").match(/\d+(\.\d+)?/g) ?? [];
  const b = new Set(String(simplified ?? "").match(/\d+(\.\d+)?/g) ?? []);
  const lost = a.filter((n) => !b.has(n));
  return { ok: lost.length === 0, lost };
}

// ---------------------------------------------------------------------------
// 词法指标：总词数与生僻词占比（两个除法指标的词法口径）
// ---------------------------------------------------------------------------

// 内置常用词词典：只覆盖语料与常见技术文档词，配合最大匹配；
// 未登录的 CJK 单字按单字词兜底，拉丁/数字串整体算一个词。
export const DEFAULT_WORD_LEXICON = [
  // 文档常用词
  "我们", "你们", "他们", "可以", "需要", "必须", "应当", "应该", "如果", "因为", "所以", "但是", "虽然", "然后", "此外", "同时", "并且", "以及", "或者", "通过", "进行", "使用", "采用", "支持", "保证", "确保", "实现", "提供", "返回", "请求", "响应", "服务", "客户端", "服务端", "接口", "文档", "系统", "数据", "参数", "配置", "错误", "异常", "失败", "成功", "重试", "超时", "时间", "次数", "结果", "记录", "日志", "状态", "处理", "操作", "方法", "方式", "情况", "问题", "说明", "注意", "建议", "例如", "比如", "以下", "上述", "每个", "所有", "一次", "三次", "五次", "分钟", "毫秒", "秒",
  // 技术词（也是分词锚点）
  "幂等", "幂等键", "幂等性", "熔断", "背压", "退避", "限流", "网关", "线程池", "死锁", "竞态", "序列化", "反序列化", "脏数据", "快照", "灰度", "回滚", "抖动", "阻塞", "吞吐", "延迟", "耗时", "并发", "缓存", "队列", "订单", "支付", "库存", "提交", "重复", "校验", "签名", "令牌", "超时时间", "重试次数", "指数退避", "故障", "切断", "写入", "上游", "下游",
];

// 生僻/专业词表：评估「生僻词占比」的固定口径，可由调用方覆盖。
export const DEFAULT_RARE_WORDS = [
  "幂等", "幂等键", "幂等性", "熔断", "背压", "退避", "指数退避", "限流", "网关", "线程池", "死锁", "竞态",
  "序列化", "反序列化", "脏数据", "快照", "灰度", "回滚", "抖动", "阻塞", "吞吐", "延迟", "耗时", "并发",
  "令牌", "签名", "队列",
];

const PUNCT_RE = /^[\s，。！？；：、“”‘’（）()\[\]【】《》〈〉…—\-·,.!?;:~～#*`>|/\\]+$/;

// 确定性中文分词：词典最大匹配 + 单字兜底 + 拉丁数字串成词。
export function tokenizeWords(text, { lexicon = DEFAULT_WORD_LEXICON } = {}) {
  const s = String(text ?? "");
  const dict = new Set(lexicon);
  let maxLen = 1;
  for (const w of dict) maxLen = Math.max(maxLen, Array.from(w).length);
  const tokens = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/u.test(ch)) { i++; continue; }
    if (/[A-Za-z0-9]/.test(ch)) {
      const m = /[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*/.exec(s.slice(i));
      if (m) { tokens.push(m[0]); i += m[0].length; continue; }
    }
    if (PUNCT_RE.test(ch)) { i++; continue; }
    let matched = null;
    const limit = Math.min(maxLen, s.length - i);
    for (let len = limit; len >= 2; len--) {
      const piece = s.slice(i, i + len);
      if (dict.has(piece)) { matched = piece; break; }
    }
    if (matched) { tokens.push(matched); i += matched.length; }
    else { tokens.push(ch); i += 1; }
  }
  return tokens;
}

// 生僻词统计：rareRatio = 生僻词数 / 总词数（题面给定除法）。
export function rareWordStats(text, { rareWords = DEFAULT_RARE_WORDS, lexicon = DEFAULT_WORD_LEXICON } = {}) {
  const rareSet = new Set(rareWords);
  // 生僻词必须进分词词典，否则会被单字兜底拆散（幂等 → 幂/等）。
  const mergedLexicon = Array.from(new Set([...lexicon, ...rareWords]));
  const tokens = tokenizeWords(text, { lexicon: mergedLexicon });
  const hits = new Map();
  let rareCount = 0;
  for (const tok of tokens) {
    if (rareSet.has(tok)) { rareCount++; hits.set(tok, (hits.get(tok) ?? 0) + 1); }
  }
  const wordCount = tokens.length;
  return {
    wordCount,
    rareCount,
    rareRatio: wordCount ? rareCount / wordCount : 0,
    hits: Object.fromEntries([...hits.entries()].sort((a, b) => b[1] - a[1])),
  };
}

// 可读性两指标：平均句长 = 总字数 / 句数；生僻词占比 = 生僻词数 / 总词数。
export function readabilityMetrics(text, options = {}) {
  const sentenceCount = countSentences(text);
  const charCount = countChars(text);
  const rare = rareWordStats(text, options);
  return {
    sentenceCount,
    charCount,
    avgSentenceLen: sentenceCount ? charCount / sentenceCount : 0,
    wordCount: rare.wordCount,
    rareCount: rare.rareCount,
    rareWordRatio: rare.rareRatio,
    rareHits: rare.hits,
  };
}

// 关键数字保留（复用 keepNumbers 的口径，返回更完整的台账）。
export function numberPreservation(original, simplified) {
  const r = keepNumbers(original, simplified);
  const before = String(original ?? "").match(/\d+(\.\d+)?/g) ?? [];
  const after = new Set(String(simplified ?? "").match(/\d+(\.\d+)?/g) ?? []);
  return { ...r, beforeCount: before.length, afterCount: [...after].length };
}
