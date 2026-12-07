
// pipeline：服务端「写库前的简化」一步的端到端编排。
//
// 架构背景（题面给定）：文档存在服务端，前端按接口读回渲染；简化是写库之前的
// 一步；改写前后两个版本都留在数据库版本表里。本模块用纯函数把这条链路立起来：
//
//   原文 → 全文术语频率政策 → 生成时段落分级（结论先行）
//        → 连接词位置感知切分 → 指标/逻辑审计 → 版本表 v1/v2 → 前端载荷
//
// 另导出 legacySimplifyDocument，按复盘描述重建旧路线（无位置判据切分、
// 全量换术语、逐句删掉句首连接词、只有全文首句分级），让三起事故可复现、
// 两条路线可在同一语料上对照。

import {
  classifyTerms,
  applyTermPlan,
  replaceTermsLegacy,
  parseDocumentBlocks,
  structureParagraph,
  renderHierarchyText,
  auditHierarchy,
  toFrontendPayload,
  splitLongDetailed,
  splitLongLegacy,
  readabilityMetrics,
  connectiveRetention,
  auditTermIntegrity,
  numberPreservation,
  outline,
} from "./simplify.mjs";

// 汇总切分诊断：按文档块（标题跳过）逐句跑计划，统计位置判据违规切点、
// 配对保留与切后句数。policy:"length" 与旧贪心装箱同节奏，用于旧路线对照。
function collectSplitDiagnostics(text, { maxLen, policy }) {
  const allCuts = [];
  const pairedBreaks = [];
  const dependentCuts = [];
  const positionViolations = [];
  const keptPairs = [];
  const outputPieces = [];
  for (const block of parseDocumentBlocks(text)) {
    if (block.kind !== "paragraph") continue;
    const sentences = block.text.split(/(?<=[。！？.!?…])/).map((x) => x.trim()).filter(Boolean);
    for (const s of sentences) {
      const detail = splitLongDetailed(s, { maxLen, policy });
      allCuts.push(...detail.cuts);
      keptPairs.push(...detail.keptPairs);
      outputPieces.push(...detail.sentences);
      for (const c of detail.cuts) {
        for (const v of c.violations ?? []) {
          const record = { sentence: s, carried: c.carried ?? null, ...v };
          positionViolations.push(record);
          if (v.kind === "split-paired-connective") pairedBreaks.push(record);
          if (v.kind === "cut-before-dependent") dependentCuts.push(record);
        }
      }
    }
  }
  return { allCuts, pairedBreaks, dependentCuts, positionViolations, keptPairs, outputPieces, cutCount: allCuts.length };
}

// 旧路线复现：独立成句后把句首连接词当冗余删掉（题面事故的确定性重建）。
const LEADING_CONNECTIVE_RE = /^(\s*(?:#{1,6}\s*)?)(之所以|是因为|因为|由于|所以|因此|因而|故而|于是|虽然|尽管|但是|但|然而|可是|不过|却|而且|并且|此外|另外|然后|接着|随后|那么|否则|如果|假如|只要|只有|无论|不管|即使|为了|以便)/;
function stripLeadingConnective(sent) {
  const m = LEADING_CONNECTIVE_RE.exec(sent);
  if (!m) return { text: sent, dropped: null };
  const rest = sent.slice(m[0].length).replace(/^[，,、]\s*/, "");
  return { text: m[1] + rest, dropped: m[2] };
}

function metricOptions(options) {
  const opts = {};
  if (options.rareWords) opts.rareWords = options.rareWords;
  if (options.wordLexicon) opts.lexicon = options.wordLexicon;
  return opts;
}

// 修复版管线：三条判据全部作为硬约束执行，产出可写库、可回滚、可渲染的结果。
export function simplifyDocument(text, options = {}) {
  const original = String(text ?? "");
  const {
    docId = "doc",
    termTable = {},
    protectAt = 2,
    maxLen = 28,
    policy = "logic",
    glossProtected = true,
  } = options;
  const mOpts = metricOptions(options);

  // 第一步：术语政策在【全文】上分类（出现次数判据）；改写按文档块执行，
  // 被保护术语的通俗注全文只加一次，且不进标题。
  const termPlan = classifyTerms(original, termTable, { protectAt });
  const glossedSet = new Set();
  const termActions = { replaced: [], protected: [], glossed: [], used: [] };

  const sourceBlocks = parseDocumentBlocks(original);
  const transformedBlocks = sourceBlocks.map((b) => {
    const applied = applyTermPlan(b.text, termPlan, {
      glossProtected: glossProtected && b.kind === "paragraph",
      alreadyGlossed: glossedSet,
    });
    for (const r of applied.replaced) termActions.replaced.push(r);
    for (const g of applied.glossed) termActions.glossed.push(g);
    termActions.used.push(...applied.used);
    return { ...b, text: applied.text };
  });
  termActions.protected = termPlan.filter((t) => t.action === "protect").map((t) => ({
    from: t.from, to: t.to, count: t.count, reason: t.reason,
  }));

  // 第二步：保留标题顺序；每个段落重做生成时分级与连接词位置感知切分。
  const newParagraphs = [];
  const newBlocks = [];
  const headings = [];
  const splitDiagnostics = [];

  for (const block of transformedBlocks) {
    if (block.kind === "heading") {
      const h = { kind: "heading", level: block.level, text: block.text };
      headings.push(h);
      newBlocks.push(h);
      continue;
    }

    // 段落先按句末标点拆成句子（术语改写后），再逐句做安全切分。
    const sourceSentences = block.text.split(/(?<=[。！？.!?…])/).map((x) => x.trim()).filter(Boolean);
    const pieces = [];
    for (const sent of sourceSentences) {
      const detail = splitLongDetailed(sent, { maxLen, policy });
      pieces.push(...detail.sentences);
      splitDiagnostics.push({
        sentence: sent,
        cuts: detail.cuts,
        keptPairs: detail.keptPairs,
        warnings: detail.warnings,
        outputSentences: detail.sentences,
      });
    }

    // 生成时分级：切分/改写后的第一句是结论，其余是支撑；角色在这里定死。
    const structured = structureParagraph(pieces.join(""), { id: `p${newParagraphs.length}` });
    newParagraphs.push(structured);
    newBlocks.push({ kind: "paragraph", index: newParagraphs.length - 1 });
  }

  const hierarchy = { blocks: newBlocks, paragraphs: newParagraphs, headings };
  const simplifiedText = renderHierarchyText(hierarchy);
  const frontend = toFrontendPayload(docId, hierarchy, null);

  // 第三步：两个除法指标（改写前后）。
  const metricsBefore = readabilityMetrics(original, mOpts);
  const metricsAfter = readabilityMetrics(simplifiedText, mOpts);

  // 第四步：第三维度（逻辑/精度/层次）审计。切分诊断直接汇总上面逐段的计划
  // （与定稿同一条切分路径）；连接词保留率对原文/定稿做词形多重集比对。
  const pairedBreaks = [];
  const dependentCuts = [];
  const cutViolations = [];
  const heldUnits = [];
  let cutCount = 0;
  for (const d of splitDiagnostics) {
    cutCount += d.cuts.length;
    heldUnits.push(...d.keptPairs);
    for (const c of d.cuts) {
      for (const v of c.violations ?? []) {
        const record = { sentence: d.sentence, ...v };
        cutViolations.push(record);
        if (v.kind === "split-paired-connective") pairedBreaks.push(record);
        if (v.kind === "cut-before-dependent") dependentCuts.push(record);
      }
    }
  }
  const conn = connectiveRetention(original, simplifiedText);
  const termAudit = auditTermIntegrity(original, simplifiedText, termPlan);
  const hierAudit = auditHierarchy(hierarchy);
  const numbers = numberPreservation(original, simplifiedText);

  const gates = {
    connectiveRetention: conn.rate === 1,
    connectivePositionSafe: cutViolations.length === 0,
    protectedTermIntegrity: termAudit.ok,
    hierarchyConclusionFirst: hierAudit.ok && hierAudit.conclusionCoverage === 1,
    numbersPreserved: numbers.ok,
  };
  const pass = Object.values(gates).every(Boolean);

  return {
    route: "balanced",
    docId: String(docId),
    options: { maxLen, policy, protectAt, glossProtected },
    original,
    simplifiedText,
    hierarchy,
    frontend,
    termPlan,
    termActions,
    splitDiagnostics,
    logic: {
      connectiveRetention: conn.rate,
      connectiveMissing: conn.missing,
      cutViolations,
      pairedBreaks,
      dependentCuts,
      heldUnits,
      cutCount,
      termIntegrity: termAudit,
      hierarchy: hierAudit,
      numbers,
    },
    metrics: { before: metricsBefore, after: metricsAfter },
    gates,
    pass,
    versions: [
      { version: 1, kind: "original", text: original },
      { version: 2, kind: "simplified", text: simplifiedText, parentVersion: 1 },
    ],
  };
}

// 旧路线（事故重建）：忠实组合复盘前的做法。
//   - 术语表所有词无差别替换（不看全文次数）；
//   - splitLongLegacy 贪心切句，切点不看连接词位置；
//   - 逐句简化的旧捷径：独立成句后把句首连接词当冗余删掉
//     （题面「因为 A 所以 B → A。B」的确定性复现）；
//   - 分级只有 outline() 的全文第一句结论，段落级层次不存在。
export function legacySimplifyDocument(text, options = {}) {
  const original = String(text ?? "");
  const { termTable = {}, maxLen = 40 } = options;
  const mOpts = metricOptions(options);

  // 术语台账按整篇走旧替换（used 与旧 replaceTerms 同口径）。
  const termLedger = replaceTermsLegacy(original, termTable);

  // 按文档块应用旧原语，保持与新管线相同的块骨架以便对照。
  const blocks = parseDocumentBlocks(original);
  const outputBlocks = [];
  const dropped = [];
  const pieces = [];

  for (const b of blocks) {
    if (b.kind === "heading") {
      outputBlocks.push({ kind: "heading", level: b.level, text: replaceTermsLegacy(b.text, termTable).text });
      continue;
    }
    const termText = replaceTermsLegacy(b.text, termTable).text;
    const splitPieces = splitLongLegacy(termText, { maxLen });
    pieces.push(...splitPieces);
    const rewritten = splitPieces.map((sent) => {
      const r = stripLeadingConnective(sent);
      if (r.dropped) dropped.push({ sentence: sent, connective: r.dropped });
      return r.text;
    });
    outputBlocks.push({ kind: "paragraph", text: rewritten.join("") });
  }

  const simplifiedText = outputBlocks
    .map((b) => (b.kind === "heading" ? `${"#".repeat(b.level)} ${b.text}` : b.text))
    .join("\n\n");

  const metricsBefore = readabilityMetrics(original, mOpts);
  const metricsAfter = readabilityMetrics(simplifiedText, mOpts);

  const diag = collectSplitDiagnostics(original, { maxLen, policy: "length" });
  const conn = connectiveRetention(original, simplifiedText);
  const termPlan = classifyTerms(original, termTable);
  const termAudit = auditTermIntegrity(original, simplifiedText, termPlan);
  const numbers = numberPreservation(original, simplifiedText);

  const outlineResult = outline(original);
  const paragraphCount = blocks.filter((b) => b.kind === "paragraph").length;
  // 旧分级只给全文一个结论；每个段落都没有自己的结论角色。
  const conclusionCoverage = paragraphCount ? 1 / paragraphCount : 1;
  const hierarchy = {
    mode: "global-first-outline",
    summary: outlineResult.summary,
    detailCount: outlineResult.details.length,
    paragraphCount,
    conclusionCoverage,
    roleBlocks: [],
  };

  const gates = {
    connectiveRetention: conn.rate === 1,
    connectivePositionSafe: diag.positionViolations.length === 0,
    protectedTermIntegrity: termAudit.ok,
    hierarchyConclusionFirst: conclusionCoverage === 1,
    numbersPreserved: numbers.ok,
  };

  return {
    route: "metrics-only-legacy",
    original,
    simplifiedText,
    termUsed: termLedger.used,
    droppedConnectives: dropped,
    pieces,
    hierarchy,
    logic: {
      connectiveRetention: conn.rate,
      connectiveMissing: conn.missing,
      positionViolations: diag.positionViolations,
      pairedBreaks: diag.pairedBreaks,
      dependentCuts: diag.dependentCuts,
      keptPairs: diag.keptPairs,
      cutCount: diag.cutCount,
      termIntegrity: termAudit,
      numbers,
    },
    metrics: { before: metricsBefore, after: metricsAfter },
    gates,
    pass: Object.values(gates).every(Boolean),
    versions: [
      { version: 1, kind: "original", text: original },
      { version: 2, kind: "simplified-legacy", text: simplifiedText, parentVersion: 1 },
    ],
  };
}

// ---------------------------------------------------------------------------
// 版本表：简化是写库前一步，改写前后两个版本都留表（内存模型，接口形状对齐 DB）
// ---------------------------------------------------------------------------

export function createVersionStore() {
  return { rows: [], nextVersion: 1 };
}

export function insertVersion(store, docId, { kind, text, meta = {} }) {
  const version = store.nextVersion;
  const row = {
    id: `${docId}:v${version}`,
    docId: String(docId),
    version,
    kind, // "original" | "simplified"
    text: String(text ?? ""),
    ...meta,
  };
  store.rows.push(row);
  store.nextVersion += 1;
  return row;
}

// 把简化结果作为 v2 写入版本表。requirePass=true（服务端默认）时，
// 审计门槛任一不过就拒绝写入，返回 { stored:false }——简化是写库前一步，
// 不合格的稿子不能进版本表、更不能被前端读回渲染。
export function commitSimplifiedVersion(store, docId, result, { requirePass = true } = {}) {
  if (requirePass && !result.pass) {
    return { stored: false, version: null, reasons: Object.entries(result.gates ?? {}).filter(([, ok]) => !ok).map(([k]) => k) };
  }
  const v2 = insertVersion(store, docId, {
    kind: "simplified",
    text: result.simplifiedText,
    meta: {
      stage: "after-simplify",
      parentVersion: store.rows.filter((r) => r.docId === String(docId) && r.kind === "original").at(-1)?.version ?? null,
      pass: result.pass,
      gates: result.gates,
      metrics: {
        avgSentenceLen: result.metrics?.after?.avgSentenceLen,
        rareWordRatio: result.metrics?.after?.rareWordRatio,
      },
      frontend: result.frontend ?? null,
    },
  });
  return { stored: true, version: v2 };
}

// 服务端写库链路：先存原文 v1，跑简化，再按门槛决定是否存简化稿 v2
// （v2 带 parentVersion 与审计结论）。requirePass 透传给 commitSimplifiedVersion。
export function simplifyAndStore(store, docId, original, options = {}) {
  const { requirePass = false, ...pipeOptions } = options;
  const v1 = insertVersion(store, docId, { kind: "original", text: original, meta: { stage: "before-simplify" } });
  const result = simplifyDocument(original, { ...pipeOptions, docId });
  const committed = commitSimplifiedVersion(store, docId, result, { requirePass });
  const versions = [v1, ...(committed.stored ? [committed.version] : [])];
  return { result, versions, stored: committed.stored, rejectedReasons: committed.reasons ?? [], store };
}

// 前端按接口读文档：默认读最新版本；可指定 version。返回的载荷即 API 响应体。
export function readDocumentApi(store, docId, version = null) {
  const rows = store.rows.filter((r) => r.docId === String(docId));
  if (!rows.length) return null;
  const row = version == null ? rows[rows.length - 1] : rows.find((r) => r.version === version) ?? null;
  if (!row) return null;
  return {
    docId: row.docId,
    version: row.version,
    kind: row.kind,
    text: row.text,
    parentVersion: row.parentVersion ?? null,
    pass: row.pass ?? null,
    metrics: row.metrics ?? null,
    blocks: row.frontend?.paragraphs ?? null,
  };
}

// 确定性重放：同一输入跑两次，可序列化投影必须深相等（题面：重放两次同样切分）。
export function assertDeterministic(run, input, options) {
  const a = run(input, options);
  const b = run(input, options);
  const ja = JSON.stringify(a);
  const jb = JSON.stringify(b);
  return { deterministic: ja === jb, runs: 2, hashA: hashString(ja), hashB: hashString(jb) };
}

// 稳定小哈希（FNV-1a，纯字符串、无随机），用于证据文件里核对两次投影一致。
export function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}
