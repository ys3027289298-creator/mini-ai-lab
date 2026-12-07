// simplify 可读性复盘的可复现评估：两条路线在固定语料上对照。
//
//   balanced（本次修复）：全文频率术语政策 + 连接词位置感知切分 + 生成时分级；
//   metrics-only（旧做法）：无判据贪心切分 + 术语全量替换 + 句首连接词剥离
//                           + 只有全文首句分级（事故重建）。
//
// 盯住的量：
//   两个旧指标（除法口径）：avgSentenceLen = 总字数 / 句数；
//                           rareWordRatio = 生僻词数 / 总词数。
//   第三个维度（题面说「还没被量到」的）：连接词位置安全/保留、配对完整、
//                           被保护术语引用完整、段落结论覆盖、数字保留、重放确定性。
//
// 无 Math.random / 无 Date；CLI 运行写 artifacts/simplify-eval.json，门槛失败退出 1。
// 被 test/simplify-feedback.test.mjs 以 import { evaluate } 复用。

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  classifyTerms,
  splitLong,
  splitLongLegacy,
  splitLongDetailed,
} from "../src/simplify.mjs";
import {
  simplifyDocument,
  legacySimplifyDocument,
  assertDeterministic,
} from "../src/pipeline.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const MODULE_DIR = resolve(HERE, "..");
const ROOT = resolve(MODULE_DIR, "..");
const FIX = join(MODULE_DIR, "fixtures");
const OUT = resolve(ROOT, "artifacts", "simplify-eval.json");

function pct(x) { return `${(x * 100).toFixed(2)}%`; }
function num(x, d = 2) { return Number(x.toFixed(d)); }

function routeSummary(r) {
  return {
    route: r.route,
    pass: r.pass,
    gates: r.gates,
    metrics: {
      before: {
        sentenceCount: r.metrics.before.sentenceCount,
        charCount: r.metrics.before.charCount,
        avgSentenceLen: num(r.metrics.before.avgSentenceLen),
        wordCount: r.metrics.before.wordCount,
        rareCount: r.metrics.before.rareCount,
        rareWordRatio: num(r.metrics.before.rareWordRatio, 4),
      },
      after: {
        sentenceCount: r.metrics.after.sentenceCount,
        charCount: r.metrics.after.charCount,
        avgSentenceLen: num(r.metrics.after.avgSentenceLen),
        wordCount: r.metrics.after.wordCount,
        rareCount: r.metrics.after.rareCount,
        rareWordRatio: num(r.metrics.after.rareWordRatio, 4),
      },
    },
    logic: {
      connectiveRetention: num(r.logic.connectiveRetention, 4),
      positionViolations: r.logic.positionViolations?.length ?? r.logic.cutViolations?.length ?? 0,
      pairedBreaks: r.logic.pairedBreaks.length,
      dependentCuts: r.logic.dependentCuts?.length ?? 0,
      heldUnits: (r.logic.heldUnits ?? r.logic.keptPairs ?? []).length,
      protectedTermOk: r.logic.termIntegrity.ok,
      protectedTerms: r.logic.termIntegrity.rows.map((t) => ({ from: t.from, before: t.before, after: t.after })),
      hierarchyCoverage: r.logic.hierarchy?.conclusionCoverage ?? r.hierarchy?.conclusionCoverage ?? null,
      hierarchyOk: r.logic.hierarchy?.ok ?? true,
      numbersOk: r.logic.numbers.ok,
      droppedConnectives: r.droppedConnectives?.length ?? 0,
    },
    simplifiedText: r.simplifiedText,
  };
}

// 单个故事用例：按 corpus.storyCases 的契约核对新/旧切分。
function runStory(c) {
  const fixed = splitLong(c.text, { maxLen: c.maxLen, policy: "logic" });
  const fixedDetail = splitLongDetailed(c.text, { maxLen: c.maxLen, policy: "logic" });
  const legacy = splitLongLegacy(c.text, { maxLen: c.maxLen });
  const legacyDetail = splitLongDetailed(c.text, { maxLen: c.maxLen, policy: "length" });

  const fixedJoined = fixed.join("");
  const fixedPaired = fixedDetail.cuts.filter((cut) =>
    (cut.violations ?? []).some((v) => v.kind === "split-paired-connective")).length;
  const legacyPaired = legacyDetail.cuts.filter((cut) =>
    (cut.violations ?? []).some((v) => v.kind === "split-paired-connective")).length;

  const checks = [];
  const fs = c.fixedShould ?? {};
  if (typeof fs.pairedBreaks === "number") checks.push({ name: "fixed-paired-breaks", ok: fixedPaired === fs.pairedBreaks, actual: fixedPaired });
  if (fs.allConnectivesRetained) {
    const words = (fs.outputContains ?? []);
    checks.push({ name: "fixed-markers-retained", ok: words.every((w) => fixedJoined.includes(w)), actual: words.map((w) => [w, fixedJoined.includes(w)]) });
  }
  for (const w of fs.outputContains ?? []) {
    if (!fs.allConnectivesRetained) checks.push({ name: `fixed-contains:${w}`, ok: fixedJoined.includes(w) });
  }
  if (typeof fs.outputCountMin === "number") checks.push({ name: "fixed-output-count-min", ok: fixed.length >= fs.outputCountMin, actual: fixed.length });
  if (fs.noCutInsideParenthesis) {
    const intact = (fs.outputContains ?? []).every((s) => fixedJoined.includes(s));
    checks.push({ name: "no-cut-inside-parenthesis", ok: intact, actual: fixedJoined });
  }
  const ls = c.legacyShould ?? {};
  if (typeof ls.pairedBreaksMin === "number") checks.push({ name: "legacy-paired-breaks-min", ok: legacyPaired >= ls.pairedBreaksMin, actual: legacyPaired });

  return {
    id: c.id,
    text: c.text,
    fixedSentences: fixed,
    legacySentences: legacy,
    fixedPairedBreaks: fixedPaired,
    legacyPairedBreaks: legacyPaired,
    checks,
    ok: checks.every((x) => x.ok),
  };
}

export function evaluate() {
  const corpus = JSON.parse(readFileSync(join(FIX, "corpus.json"), "utf8"));
  const routeOptions = {
    termTable: corpus.termTable,
    protectAt: corpus.protectAt,
    maxLen: corpus.maxLen,
    glossProtected: corpus.glossProtected,
    rareWords: corpus.rareWords,
  };

  const docs = [];
  const classificationChecks = [];
  for (const name of corpus.docs) {
    const text = readFileSync(join(FIX, name), "utf8");
    const balanced = simplifyDocument(text, { ...routeOptions, docId: name });
    const legacy = legacySimplifyDocument(text, routeOptions);
    const determinism = assertDeterministic(simplifyDocument, text, { ...routeOptions, docId: name });

    const bSum = routeSummary(balanced);
    const lSum = routeSummary(legacy);
    const reduction = (bSum.metrics.before.avgSentenceLen - bSum.metrics.after.avgSentenceLen) / bSum.metrics.before.avgSentenceLen;
    const rareImproved = bSum.metrics.after.rareWordRatio < bSum.metrics.before.rareWordRatio;

    docs.push({
      name,
      balanced: bSum,
      legacy: lSum,
      determinism,
      avgLenReduction: num(reduction, 4),
      rareImproved,
    });

    // 术语分类 ground truth（corpus.expectedClassification）
    const plan = classifyTerms(text, corpus.termTable, { protectAt: corpus.protectAt });
    for (const [term, expectedAction] of Object.entries(corpus.expectedClassification[name] ?? {})) {
      const row = plan.find((t) => t.from === term);
      classificationChecks.push({
        doc: name, term, expected: expectedAction, actual: row?.action ?? "missing",
        count: row?.count ?? 0, ok: row?.action === expectedAction,
      });
    }
  }

  const stories = corpus.storyCases.map(runStory);

  // 汇总门槛
  const balancedDocsPass = docs.every((d) => d.balanced.pass);
  const determinismPass = docs.every((d) => d.determinism.deterministic);
  const reductionPass = docs.every((d) => d.avgLenReduction >= corpus.gates.minAvgLenReductionRatio);
  const rarePass = docs.every((d) => d.rareImproved);
  const classificationPass = classificationChecks.every((c) => c.ok);
  const storiesPass = stories.every((s) => s.ok);
  // 旧路线必须在第三维度上翻车，否则说明对照没有复现事故。
  const legacyReproduces = docs.some((d) => {
    const l = d.legacy;
    return !l.pass && (
      l.logic.connectiveRetention < 1 ||
      l.logic.positionViolations > 0 ||
      !l.logic.protectedTermOk ||
      l.logic.hierarchyCoverage < 1 ||
      l.logic.droppedConnectives > 0
    );
  });

  const gates = {
    balancedAllDocsPass: balancedDocsPass,
    determinismReplay: determinismPass,
    avgLenReductionMin: reductionPass,
    rareRatioImproved: rarePass,
    termClassification: classificationPass,
    storyContracts: storiesPass,
    legacyRouteReproducesIncident: legacyReproduces,
  };
  const allGatesPassed = Object.values(gates).every(Boolean);

  return {
    tool: "simplify/eval/evaluate.mjs",
    formulas: corpus.metricFormulas,
    threshold: { protectAt: corpus.protectAt, maxLen: corpus.maxLen, minAvgLenReductionRatio: corpus.gates.minAvgLenReductionRatio },
    gates,
    allGatesPassed,
    docs,
    classificationChecks,
    stories,
  };
}

function printReport(report) {
  console.log("== simplify 双路线评估 ==");
  console.log(`门槛总览: ${report.allGatesPassed ? "全部通过 ✅" : "存在失败 ❌"}`);
  for (const [k, v] of Object.entries(report.gates)) console.log(`  - ${k}: ${v ? "pass" : "FAIL"}`);
  for (const d of report.docs) {
    const b = d.balanced, l = d.legacy;
    console.log(`\n[${d.name}] 确定性重放=${d.determinism.deterministic} (${d.determinism.hashA})`);
    console.log("  指标            原文        修复路线      旧指标路线");
    console.log(`  平均句长(字)    ${String(b.metrics.before.avgSentenceLen).padStart(8)}   ${String(b.metrics.after.avgSentenceLen).padStart(8)}   ${String(l.metrics.after.avgSentenceLen).padStart(8)}  (修复降幅 ${pct(d.avgLenReduction)})`);
    console.log(`  生僻词占比      ${pct(b.metrics.before.rareWordRatio).padStart(8)}   ${pct(b.metrics.after.rareWordRatio).padStart(8)}   ${pct(l.metrics.after.rareWordRatio).padStart(8)}`);
    console.log(`  句数/词数       ${b.metrics.before.sentenceCount}/${b.metrics.before.wordCount}   ${b.metrics.after.sentenceCount}/${b.metrics.after.wordCount}   ${l.metrics.after.sentenceCount ?? "-"}`);
    console.log(`  第三维度        连接词保留=${b.logic.connectiveRetention} 位置违规=${b.logic.positionViolations} 配对断口=${b.logic.pairedBreaks} 术语完整=${b.logic.protectedTermOk} 结论覆盖=${b.logic.hierarchyCoverage}`);
    console.log(`  旧路线第三维度  连接词保留=${l.logic.connectiveRetention} 位置违规=${l.logic.positionViolations} 配对断口=${l.logic.pairedBreaks} 术语完整=${l.logic.protectedTermOk} 结论覆盖=${l.logic.hierarchyCoverage} 删连接词=${l.logic.droppedConnectives}`);
  }
  console.log("\n[术语分类]");
  for (const c of report.classificationChecks) console.log(`  ${c.doc} ${c.term} 出现${c.count}次 → ${c.actual}（期望 ${c.expected}）${c.ok ? "" : "  <<< MISMATCH"}`);
  console.log("\n[故事契约]");
  for (const s of report.stories) console.log(`  ${s.id}: ${s.ok ? "pass" : "FAIL"} (fixed配对断口=${s.fixedPairedBreaks}, legacy配对断口=${s.legacyPairedBreaks})`);
}

function main() {
  const report = evaluate();
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 2) + "\n", "utf8");
  printReport(report);
  console.log(`\n证据已写入 ${OUT}`);
  if (!report.allGatesPassed) {
    console.error("simplify eval: 存在未通过门槛");
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
