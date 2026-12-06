// 两条路线的指标对照评估：
//   路线 A 宽容解析 + 跳过记录（本模块 parseDocument 默认）
//   路线 B 强制规范 + 校验拦截（parseDocument strategy:'strict' + validateConformance）
// 指标：完整率（正确进入目录的标准答案标题 / 原文标题数）、漏检率、作者负担（必改编辑数/被拦截文档数），
//       以及盯住的三项焦点误差率（跳级补齐、引用识别、编号来源，门槛 0.2）与确定性。
// 运行：node outline/eval/evaluate.mjs   （写出 artifacts/outline-eval.json）
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import {
  parseDocument,
  legacyParse,
  validateConformance,
  splitBodyNumber,
  isDeterministic,
} from "../src/outline.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const FIX = join(ROOT, "outline", "fixtures");

function loadCorpus() {
  return JSON.parse(readFileSync(join(FIX, "corpus.json"), "utf8"));
}

// 用标准答案标题集合核对扁平目录，返回命中/未命中
function matchExpected(flat, expected) {
  const byTitle = new Map(flat.map((n) => [n.title, n]));
  const matched = [];
  const missing = [];
  for (const e of expected) {
    const row = byTitle.get(e.title);
    if (!row) {
      missing.push({ id: e.id, title: e.title });
      continue;
    }
    // 编号焦点还要核对 no 以正文为准
    if (e.no != null && String(row.no) !== String(e.no)) {
      missing.push({ id: e.id, title: e.title, reason: `编号不一致：目录=${row.no} 正文=${e.no}` });
      continue;
    }
    matched.push({ id: e.id, title: e.title, row });
  }
  return { matched, missing };
}

// 生成式鲁棒语料：固定结构、无随机，保证可复现
function generatedCases() {
  const jumpCases = [];
  const jumpPairs = [[2, 4], [2, 5], [1, 3], [3, 5], [1, 6], [2, 6], [4, 6]];
  jumpPairs.forEach(([prev, to], i) => {
    const lines = ["# 根文档", "根文档正文。"];
    for (let lv = 2; lv <= prev; lv += 1) lines.push(`${"#".repeat(lv)} 前置层级${lv}`);
    lines.push(`${"#".repeat(to)} 跳级标题${i}`);
    lines.push(`${"#".repeat(Math.min(6, to + 1))} 跳级子节${i}`);
    jumpCases.push({
      id: `gen-jump-${i}`,
      text: lines.join("\n"),
      titles: [`跳级标题${i}`, `跳级子节${i}`],
      fillCount: to - prev - 1,
    });
  });

  const quoteCases = [
    { id: "gen-quote-0", text: "# 普通文档\n\n> # 引用章\n>\n> 正文\n", titles: ["引用章"], level: 1 },
    { id: "gen-quote-1", text: "# 普通文档\n\n> ## 引用节\n", titles: ["引用节"], level: 2 },
    { id: "gen-quote-2", text: "# 普通文档\n\n> > # 嵌套引用标题\n", titles: ["嵌套引用标题"], level: 1 },
    { id: "gen-quote-3", text: "# 普通文档\n\n> # 带冒号：引用标题\n", titles: ["带冒号：引用标题"], level: 1 },
    { id: "gen-quote-4", text: "# 普通文档\n\n>> ## 深层引用节\n", titles: ["深层引用节"], level: 2 },
    { id: "gen-quote-5", text: "# 普通文档\n\n> ### 引用三级\n>\n> > # 再嵌套一级\n", titles: ["引用三级", "再嵌套一级"], level: 3 },
  ];

  const numberCases = [
    { content: "3.1 安装依赖", no: "3.1", title: "安装依赖" },
    { content: "12.3.4 深层编号", no: "12.3.4", title: "深层编号" },
    { content: "1. 概述", no: "1", title: "概述" },
    { content: "2、背景", no: "2", title: "背景" },
    { content: "3) 方法", no: "3", title: "方法" },
    { content: "第四章 总体设计", no: "第四章", title: "总体设计" },
    { content: "第2节 流程", no: "第2节", title: "流程" },
    { content: "一、引言", no: "一", title: "引言" },
    { content: "（二）分类", no: "二", title: "分类" },
    { content: "(3) 细则", no: "3", title: "细则" },
    { content: "普通无编号标题", no: null, title: "普通无编号标题" },
  ];
  const numberDocs = numberCases.map((c) => ({
    id: `gen-num-${c.no ?? "none"}-${c.title}`,
    text: `# 编号文档\n\n## ${c.content}\n`,
    expect: c,
  }));

  const boundaryDocs = [
    {
      id: "gen-boundary-fence",
      text: "# 真标题\n\n```bash\n# 这是代码注释\n## 也是代码注释\n```\n\n## 真二级\n",
      titles: ["真标题", "真二级"],
      forbidden: ["这是代码注释", "也是代码注释"],
    },
    {
      id: "gen-boundary-bold-label",
      text: "# 文档\n\n- **参数说明**：`id` 是整数。\n- **返回示例**：{}\n\n## 真章节\n",
      titles: ["文档", "真章节"],
      forbidden: ["参数说明", "返回示例"],
    },
    {
      id: "gen-boundary-paragraph-bold",
      text: "# 文档\n\n**注意：** 这是正文里的强调，不是标题。\n\n## 真章节\n",
      titles: ["文档", "真章节"],
      forbidden: ["注意：** 这是正文里的强调"],
    },
  ];

  return { jumpCases, quoteCases, numberDocs, boundaryDocs };
}

export function evaluate() {
  const corpus = loadCorpus();
  const gen = generatedCases();
  const perDoc = [];

  // ---- 故事语料：两条路线 + 旧生产逻辑 + 规范校验 ----
  let totalExpected = 0;
  const tolerantHit = new Set();
  const strictHit = new Set();
  const focus = {
    jump: { errors: 0, total: 0, cases: [] },
    quote: { errors: 0, total: 0, cases: [] },
    numbering: { errors: 0, total: 0, cases: [] },
    colon: { errors: 0, total: 0, cases: [] },
  };
  let strictEditActions = 0;
  let strictBlockedDocs = 0;
  let tolerantReviewItems = 0;
  const determinismChecks = [];

  for (const doc of corpus.docs) {
    const text = readFileSync(join(FIX, doc.file), "utf8");
    const tol = parseDocument(text, { strategy: "tolerant" });
    const strict = parseDocument(text, { strategy: "strict" });
    const legacy = legacyParse(text);
    const validation = validateConformance(text);

    const tMatch = matchExpected(tol.flat, doc.expected);
    const sMatch = matchExpected(strict.flat, doc.expected);
    doc.expected.forEach((e) => {
      totalExpected += 1;
      if (tMatch.matched.some((m) => m.id === e.id)) tolerantHit.add(`${doc.id}:${e.id}`);
      if (sMatch.matched.some((m) => m.id === e.id)) strictHit.add(`${doc.id}:${e.id}`);
      for (const tag of e.focus ?? []) {
        if (focus[tag]) {
          focus[tag].total += 1;
          const ok = tMatch.matched.some((m) => m.id === e.id);
          if (!ok) {
            focus[tag].errors += 1;
            focus[tag].cases.push({ doc: doc.id, title: e.title, problem: "宽容路线未正确恢复" });
          }
        }
      }
    });

    // 跳级补齐的额外结构断言：部署手册必须产生占位层级且 H4 挂在占位链下
    if (doc.id === "deploy-guide") {
      const jumpRow = tol.flat.find((n) => n.title === "环境变量配置");
      const jumpOk = Boolean(jumpRow) && tol.stats.placeholderCount >= 1 && jumpRow.depth === jumpRow.level - 1;
      focus.jump.total += 1; // 结构性用例单独计一次
      if (!jumpOk) {
        focus.jump.errors += 1;
        focus.jump.cases.push({ doc: doc.id, title: "环境变量配置", problem: "占位补齐结构不正确" });
      }
    }

    strictEditActions += validation.authorEditActions;
    if (validation.blocked) strictBlockedDocs += 1;
    tolerantReviewItems += tol.stats.inferredCount;
    determinismChecks.push({ doc: doc.id, deterministic: isDeterministic(text) });

    perDoc.push({
      id: doc.id,
      expected: doc.expected.length,
      tolerant: {
        toc: tol.flat.length,
        matched: tMatch.matched.length,
        missing: tMatch.missing,
        skipped: tol.skipped.length,
        ledgerHolds: tol.invariant.holds,
        placeholders: tol.stats.placeholderCount,
        inferred: tol.stats.inferredCount,
      },
      strict: {
        toc: strict.flat.length,
        matched: sMatch.matched.length,
        missing: sMatch.missing,
        skipped: strict.skipped.length,
        ledgerHolds: strict.invariant.holds,
      },
      legacy: { toc: legacy.flat.length, dropped: legacy.dropped.map((d) => d.title) },
      validation: { blocked: validation.blocked, violations: validation.violations.length, counts: validation.counts },
    });
  }

  // ---- 生成式鲁棒语料：焦点误差率 ----
  const genJumpErrors = [];
  for (const c of gen.jumpCases) {
    const r = parseDocument(c.text);
    const titles = new Set(r.flat.map((n) => n.title));
    const missing = c.titles.filter((t) => !titles.has(t));
    const phOk = r.stats.placeholderCount === c.fillCount;
    determinismChecks.push({ doc: c.id, deterministic: isDeterministic(c.text) });
    focus.jump.total += c.titles.length;
    focus.jump.errors += missing.length;
    if (!phOk) {
      focus.jump.total += 1;
      focus.jump.errors += 1;
      genJumpErrors.push({ id: c.id, problem: `占位数量 ${r.stats.placeholderCount} != ${c.fillCount}` });
    }
    if (missing.length) genJumpErrors.push({ id: c.id, missing });
  }

  const genQuoteErrors = [];
  for (const c of gen.quoteCases) {
    const r = parseDocument(c.text);
    const row = r.flat.find((n) => n.title === c.titles[0]);
    const ok = row && row.source === "blockquote-atx" && row.level === c.level;
    determinismChecks.push({ doc: c.id, deterministic: isDeterministic(c.text) });
    focus.quote.total += c.titles.length;
    // 该用例的其余标题（如 gen-quote-5 有两个）也核对
    const allOk = c.titles.every((t) => r.flat.some((n) => n.title === t && n.source === "blockquote-atx"));
    if (!ok || !allOk) {
      focus.quote.errors += c.titles.length;
      genQuoteErrors.push({ id: c.id, got: r.flat.map((n) => `${n.title}@${n.source}L${n.level}`) });
    }
  }

  const genNumberErrors = [];
  for (const c of gen.numberDocs) {
    const r = parseDocument(c.text);
    const row = r.flat.find((n) => n.title === c.expect.title);
    const gotNo = row ? String(row.no) : null;
    const wantNo = c.expect.no == null ? String(r.flat[0]?.no ?? "") : c.expect.no;
    // 无编号用例：H1“编号文档”生成 1，H2 普通标题生成 1.1；这里只核对 splitBodyNumber 契约
    const split = splitBodyNumber(c.expect.content);
    const splitOk = split.bodyNo === c.expect.no && split.title === c.expect.title;
    const rowOk = c.expect.no == null ? splitOk : Boolean(row && gotNo === c.expect.no);
    focus.numbering.total += 1;
    if (!splitOk || !rowOk) {
      focus.numbering.errors += 1;
      genNumberErrors.push({ id: c.id, content: c.expect.content, split, gotNo, wantNo });
    }
    determinismChecks.push({ doc: c.id, deterministic: isDeterministic(c.text) });
  }

  // ---- 边界（防误判）语料：宽容不能把正文/代码当成标题 ----
  const boundaryResults = [];
  for (const c of gen.boundaryDocs) {
    const r = parseDocument(c.text);
    const titles = r.flat.map((n) => n.title);
    const forbiddenHit = c.forbidden.filter((f) => titles.some((t) => t.includes(f.slice(0, 6))));
    const expectedOk = c.titles.every((t) => titles.includes(t));
    const ok = expectedOk && forbiddenHit.length === 0;
    boundaryResults.push({ id: c.id, ok, titles, forbiddenHit });
    determinismChecks.push({ doc: c.id, deterministic: isDeterministic(c.text) });
  }

  // ---- 确定性汇总 ----
  const detFailures = determinismChecks.filter((d) => !d.deterministic);

  // ---- 两路线指标 ----
  const tolerantCompleteness = tolerantHit.size / totalExpected;
  const strictCompleteness = strictHit.size / totalExpected;
  const docsCount = corpus.docs.length;

  const strategies = {
    "tolerant-log": {
      label: "宽容解析 + 跳过记录（选定路线）",
      firstPassCompleteness: Number(tolerantCompleteness.toFixed(4)),
      missRate: Number((1 - tolerantCompleteness).toFixed(4)),
      recovered: tolerantHit.size,
      totalExpected,
      mandatoryAuthorEditActions: 0,
      blockedDocuments: 0,
      optionalReviewItems: tolerantReviewItems,
      authorBurdenPerDoc: 0,
      ledgerEquation: "tocCount + skippedCount = candidateTotal（每份文档 holds=true）",
    },
    "strict-validate": {
      label: "强制规范 + 校验拦截（对照路线）",
      firstPassCompleteness: Number(strictCompleteness.toFixed(4)),
      missRate: Number((1 - strictCompleteness).toFixed(4)),
      recovered: strictHit.size,
      totalExpected,
      mandatoryAuthorEditActions: strictEditActions,
      blockedDocuments: strictBlockedDocs,
      optionalReviewItems: 0,
      authorBurdenPerDoc: Number((strictEditActions / docsCount).toFixed(2)),
      ledgerEquation: "规范外形态不进扫描口径，由 validateConformance 出违规并拦截",
    },
  };

  const gate = (rate) => rate <= 0.2;
  const focusRates = {};
  for (const [k, v] of Object.entries(focus)) {
    focusRates[k] = { ...v, rate: v.total ? Number((v.errors / v.total).toFixed(4)) : 0, withinGate: gate(v.total ? v.errors / v.total : 0) };
  }

  const gates = {
    "jump-error<=0.2": focusRates.jump.withinGate,
    "quote-error<=0.2": focusRates.quote.withinGate,
    "numbering-error<=0.2": focusRates.numbering.withinGate,
    "colon-error<=0.2": focusRates.colon.withinGate,
    "determinism": detFailures.length === 0,
    "boundary-no-false-positive": boundaryResults.every((b) => b.ok),
    "tolerant-completeness>=strict": tolerantCompleteness >= strictCompleteness,
    "tolerant-burden<=strict": strategies["tolerant-log"].mandatoryAuthorEditActions <= strategies["strict-validate"].mandatoryAuthorEditActions,
  };

  const chosen = gates["tolerant-completeness>=strict"] && gates["tolerant-burden<=strict"]
    ? "tolerant-log"
    : "strict-validate";

  return {
    task: "outline-toc-tolerant-parsing",
    generatedAt: new Date().toISOString(),
    node: process.version,
    metricDefinitions: {
      completeness: "正确进入目录（编号焦点还要求 no 等于正文编号）的标准答案标题数 / 语料标题总数",
      missRate: "1 - completeness；台账口径另算 skipped/candidateTotal",
      authorBurden: "强制路线=校验违规条数（每条至少一次作者编辑）+ 被拦截文档数；宽容路线=0 次强制编辑，inferred 项为可选复核留痕",
      focusErrorRate: "焦点下未正确恢复的标题（含结构/编号错误）数 / 焦点用例数；门槛 0.2",
    },
    storyReproduction: perDoc.map((d) => ({
      id: d.id,
      tolerantToc: d.tolerant.toc,
      tolerantMatched: d.tolerant.matched,
      legacyToc: d.legacy.toc,
      legacyDropped: d.legacy.dropped,
      strictToc: d.strict.toc,
      strictMatched: d.strict.matched,
      validation: d.validation,
    })),
    perDoc,
    focusRates,
    generatedRobustness: {
      jumpCases: gen.jumpCases.length,
      quoteCases: gen.quoteCases.length,
      numberCases: gen.numberDocs.length,
      jumpErrors: genJumpErrors,
      quoteErrors: genQuoteErrors,
      numberErrors: genNumberErrors,
      boundary: boundaryResults,
      determinismChecks: determinismChecks.length,
      determinismFailures: detFailures,
    },
    strategies,
    gates,
    chosenStrategy: chosen,
    allGatesPassed: Object.values(gates).every(Boolean),
  };
}

function main() {
  const report = evaluate();
  const outDir = join(ROOT, "artifacts");
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, "outline-eval.json");
  writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", "utf8");

  console.log("== outline 两路线指标 ==");
  for (const [k, s] of Object.entries(report.strategies)) {
    console.log(`  ${k}: 完整率=${s.firstPassCompleteness} (${s.recovered}/${s.totalExpected}) 漏检率=${s.missRate} 强制编辑=${s.mandatoryAuthorEditActions} 拦截文档=${s.blockedDocuments} 可选复核=${s.optionalReviewItems}`);
  }
  console.log("== 焦点误差率（门槛 0.2）==");
  for (const [k, f] of Object.entries(report.focusRates)) {
    console.log(`  ${k}: ${f.errors}/${f.total} = ${f.rate} ${f.withinGate ? "PASS" : "FAIL"}`);
  }
  console.log("确定性检查:", report.generatedRobustness.determinismChecks, "次，失败", report.generatedRobustness.determinismFailures.length);
  console.log("边界防误判:", report.generatedRobustness.boundary.every((b) => b.ok) ? "PASS" : "FAIL");
  console.log("选定路线:", report.chosenStrategy, "| 全部门槛:", report.allGatesPassed ? "PASS" : "FAIL");
  console.log("写出:", outPath);
  if (!report.allGatesPassed) process.exitCode = 1;
}

// 直接运行时才写文件；被 verify.mjs import 时只导出 evaluate
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
