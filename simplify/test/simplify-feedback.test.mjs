// simplify 反馈任务的回归测试：可读性复盘三起事故的修复契约 + 两个除法指标
// 与第三个维度门槛 + 确定性 + 版本表链路。
// 运行：node --test simplify/test/ （或仓库根 npm test / bash verify.sh）

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  splitLong,
  splitLongLegacy,
  splitLongDetailed,
  judgeCut,
  findConnectives,
  replaceTerms,
  replaceTermsLegacy,
  classifyTerms,
  structureParagraph,
  hierarchizeDocument,
  auditHierarchy,
  readabilityMetrics,
  splitIntoSentences,
  tokenizeWords,
  countChars,
  countSentences,
} from "../src/simplify.mjs";
import {
  simplifyDocument,
  legacySimplifyDocument,
  createVersionStore,
  simplifyAndStore,
  commitSimplifiedVersion,
  readDocumentApi,
  assertDeterministic,
} from "../src/pipeline.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FX = join(HERE, "..", "fixtures");
const corpus = JSON.parse(readFileSync(join(FX, "corpus.json"), "utf8"));
const apiDoc = readFileSync(join(FX, "api-doc.md"), "utf8");
const runbookDoc = readFileSync(join(FX, "runbook.md"), "utf8");
const opts = {
  termTable: corpus.termTable,
  protectAt: corpus.protectAt,
  maxLen: corpus.maxLen,
  glossProtected: corpus.glossProtected,
  rareWords: corpus.rareWords,
};

const CAUSAL = "因为上游服务超时，所以客户端会自动重试三次，最多重试五次。";
const TURN = "虽然重试可以恢复大部分超时失败，但是无限重试会放大故障，还会拖垮下游。";

// ---------- 既有 API 不回归 ----------
test("既有 splitLong 契约：短句不动、逗号长句拆开且每句不过长", () => {
  assert.deepEqual(splitLong("abc。"), ["abc。"]);
  const r = splitLong("一，二，三，四，五，六", { maxLen: 5 });
  assert.ok(r.length > 1);
  assert.ok(r.every((s) => s.length <= 8), JSON.stringify(r));
  // 无连接词时新逻辑策略与旧贪心装箱结果一致
  assert.deepEqual(splitLong("一，二，三，四，五，六", { maxLen: 5 }), splitLongLegacy("一，二，三，四，五，六", { maxLen: 5 }));
});

test("既有 replaceTerms 契约：替换、记录、未出现不记录", () => {
  assert.equal(replaceTerms("用 API 调", { API: "接口" }).text, "用 接口 调");
  assert.deepEqual(replaceTerms("用 API", { API: "接口" }).used, ["API"]);
  assert.deepEqual(replaceTerms("abc", { API: "x" }).used, []);
});

// ---------- 事故一：连接词位置判据与安全切分 ----------
test("连接词位置可判断：因为在句首、所以在从句首且是配对后项", () => {
  const hits = findConnectives(CAUSAL);
  const yin = hits.find((h) => h.word === "因为");
  const suo = hits.find((h) => h.word === "所以");
  assert.ok(yin && yin.start === 0);
  assert.equal(yin.pairRole, "opener");
  assert.ok(suo && suo.atClauseStart);
  assert.equal(suo.pairRole, "partner");
  assert.equal(suo.pairRelation, "causal");
});

test("判据：旧逗号断口落在配对后项之前 → split-paired-connective", () => {
  const commaAt = CAUSAL.indexOf("，");
  const v = judgeCut(CAUSAL, commaAt);
  assert.ok(v.violations.some((x) => x.kind === "split-paired-connective"));
  assert.equal(v.carried, "所以");
});

test("判据：没有配对前项时，句首连接词作为新句首携带，断口合规", () => {
  const s = "请求超时，所以服务端会重试三次。";
  const v = judgeCut(s, s.indexOf("，"));
  assert.equal(v.ok, true, JSON.stringify(v.violations));
  assert.equal(v.carried, "所以");
  const r = splitLong(s, { maxLen: 10 });
  assert.deepEqual(r, ["请求超时。", "所以服务端会重试三次。"]);
  assert.ok(r[1].startsWith("所以"));
});

test("修复切分：逻辑优先把因为…所以配对留在同一句，接受超长", () => {
  const r = splitLong(CAUSAL, { maxLen: 12, policy: "logic" });
  assert.deepEqual(r, ["因为上游服务超时，所以客户端会自动重试三次。", "最多重试五次。"]);
  assert.ok(r[0].length > 12);
  const detail = splitLongDetailed(CAUSAL, { maxLen: 12, policy: "logic" });
  assert.equal(detail.cuts.filter((c) => (c.violations ?? []).length).length, 0);
  assert.ok(detail.keptPairs.some((k) => k.kind === "split-paired-connective"));
});

test("旧切分复现事故路径：配对断口下刀成两句", () => {
  const r = splitLongLegacy(CAUSAL, { maxLen: 12 });
  assert.deepEqual(r, ["因为上游服务超时。", "所以客户端会自动重试三次。", "最多重试五次。"]);
  const detail = splitLongDetailed(CAUSAL, { maxLen: 12, policy: "length" });
  assert.ok(detail.cuts.some((c) => (c.violations ?? []).some((v) => v.kind === "split-paired-connective")));
});

test("转折配对同样保住：虽然…但是不被拆到两个输出句", () => {
  const r = splitLong(TURN, { maxLen: 14, policy: "logic" });
  const joined = r.join("");
  assert.ok(joined.includes("虽然") && joined.includes("但是"));
  // 配对整组在同一句
  const pairSentence = r.find((s) => s.includes("虽然") && s.includes("但是"));
  assert.ok(pairSentence);
  const legacy = splitLongLegacy(TURN, { maxLen: 14 });
  assert.ok(legacy.some((s) => s.startsWith("虽然") && !s.includes("但是")));
});

test("端到端旧路线把因果句改成 A。B：连接词被剥离、逻辑门槛失败", () => {
  const legacy = legacySimplifyDocument(CAUSAL, { termTable: {}, maxLen: 12 });
  assert.ok(!legacy.simplifiedText.includes("因为"));
  assert.ok(!legacy.simplifiedText.includes("所以"));
  assert.ok(legacy.droppedConnectives.length >= 2);
  assert.equal(legacy.gates.connectiveRetention, false);
  assert.equal(legacy.pass, false);
});

test("端到端修复管线：因果标记全保留且五项门槛全过", () => {
  const r = simplifyDocument(CAUSAL, { termTable: {}, maxLen: 12 });
  assert.ok(r.simplifiedText.includes("因为") && r.simplifiedText.includes("所以"));
  assert.deepEqual(Object.values(r.gates), [true, true, true, true, true]);
  assert.equal(r.logic.pairedBreaks.length, 0);
  assert.equal(r.logic.connectiveRetention, 1);
});

test("依附性接续从句（而不是/直到/并）不被切成残句", () => {
  const cases = [
    ["接口要靠幂等挡住重复请求，而不是靠调用方自觉。", 16, "而不是靠调用方自觉"],
    ["生产者把速率降到每秒 100 个请求以内，直到队列积压回落。", 24, "直到队列积压回落"],
  ];
  for (const [text, maxLen, tail] of cases) {
    const r = splitLong(text, { maxLen, policy: "logic" });
    assert.ok(r.join("").includes(tail), JSON.stringify(r));
    assert.ok(!r.some((s) => s.startsWith(tail.slice(0, 2))), `出现残句: ${JSON.stringify(r)}`);
  }
});

test("括号注释与反引号代码跨度内的标点不是切点", () => {
  const s = "创建订单接口必须保证幂等（同样的请求发多次，结果都一样）。";
  assert.deepEqual(splitLong(s, { maxLen: 20 }), [s]);
  const withCode = "调用接口 `GET /a,b` 时要带签名，失败则重试。";
  const spans = splitLongDetailed(withCode, { maxLen: 4 });
  assert.ok(spans.sentences.join("").includes("`GET /a,b`"));
});

test("确定性：同一文档重放两次切分与整条管线结果深相等", () => {
  const a = splitLongDetailed(apiDoc, { maxLen: 32 });
  const b = splitLongDetailed(apiDoc, { maxLen: 32 });
  assert.deepEqual(a.sentences, b.sentences);
  const d = assertDeterministic(simplifyDocument, apiDoc, opts);
  assert.equal(d.deterministic, true);
  const r1 = simplifyDocument(runbookDoc, opts);
  const r2 = simplifyDocument(runbookDoc, opts);
  assert.equal(JSON.stringify(r1), JSON.stringify(r2));
});

// ---------- 事故二：术语按全文出现次数分两类 ----------
test("术语分类判据就是全文出现次数：≥2 保护、=1 可换、=0 缺席", () => {
  const plan = classifyTerms(apiDoc, corpus.termTable, { protectAt: 2 });
  const by = Object.fromEntries(plan.map((t) => [t.from, t]));
  assert.equal(by["幂等"].action, "protect");
  assert.ok(by["幂等"].count >= 2);
  assert.equal(by["退避"].action, "protect");
  assert.equal(by["熔断"].action, "protect");
  assert.equal(by["背压"].count, 1);
  assert.equal(by["背压"].action, "replace");
  assert.equal(by["快照"].action, "absent");

  const rb = Object.fromEntries(classifyTerms(runbookDoc, corpus.termTable).map((t) => [t.from, t]));
  assert.equal(rb["快照"].action, "replace");
  assert.equal(rb["灰度"].count, 2);
  assert.equal(rb["灰度"].action, "protect");
});

test("新 replaceTerms 默认复用感知：保护重复术语、替换单次术语", () => {
  const repeated = "幂等是约束条件。重试时还要校验幂等。";
  const r = replaceTerms(repeated, { 幂等: "重复执行结果一样" });
  assert.equal(r.text, repeated);
  assert.deepEqual(r.used, []);
  assert.equal(r.protected[0].from, "幂等");
  const once = replaceTerms("这里只提一次熔断。", { 熔断: "故障自动断开" });
  assert.equal(once.text, "这里只提一次故障自动断开。");
  assert.deepEqual(once.used, ["熔断"]);
});

test("旧 replaceTermsLegacy 无差别替换全部出现（事故二复现）", () => {
  const r = replaceTermsLegacy("幂等是约束。幂等被后文引用。", { 幂等: "重复执行结果一样" });
  assert.ok(!r.text.includes("幂等"));
  assert.equal((r.text.match(/重复执行结果一样/g) ?? []).length, 2);
});

test("修复管线在 api-doc 上：单次术语被换、复用术语全保留、注释只加一次", () => {
  const r = simplifyDocument(apiDoc, opts);
  assert.ok(r.simplifiedText.includes("下游限速"));
  assert.ok(!r.simplifiedText.includes("背压"));
  const before = (apiDoc.match(/幂等/g) ?? []).length;
  const after = (r.simplifiedText.match(/幂等/g) ?? []).length;
  assert.ok(after >= before, `幂等 ${before} -> ${after}`);
  assert.equal(r.termActions.glossed.filter((g) => g.from === "幂等").length, 1);
  assert.equal(r.logic.termIntegrity.ok, true);
  assert.equal(r.gates.protectedTermIntegrity, true);
});

test("旧管线在同一语料上换掉被引用术语，术语完整性门槛失败", () => {
  const l = legacySimplifyDocument(apiDoc, opts);
  assert.equal(l.logic.termIntegrity.ok, false);
  assert.equal(l.gates.protectedTermIntegrity, false);
  assert.ok(l.simplifiedText.includes("同样的请求发多次"));
});

// ---------- 事故三：生成时分级，每段第一句是结论 ----------
test("structureParagraph 字符串模式：首句结论、其余支撑、角色有序", () => {
  const p = structureParagraph("结论句。支撑一。支撑二。");
  assert.equal(p.conclusion.text, "结论句。");
  assert.deepEqual(p.supports.map((s) => s.text), ["支撑一。", "支撑二。"]);
  assert.deepEqual(p.blocks.map((b) => b.role), ["conclusion", "support", "support"]);
});

test("structureParagraph 对象模式是生成时布局构造器：结论恒在第一位", () => {
  const p = structureParagraph({ conclusion: "重点结论。", details: ["细节甲。", "细节乙。"] });
  assert.equal(p.blocks[0].role, "conclusion");
  assert.equal(p.blocks[0].text, "重点结论。");
  assert.equal(p.blocks[1].role, "support");
  assert.equal(p.blocks.length, 3);
});

test("整份 api-doc 每个段落都有结论且位于首块，层级审计通过", () => {
  const h = hierarchizeDocument(apiDoc);
  assert.equal(h.paragraphs.length, 10);
  const a = auditHierarchy(h);
  assert.equal(a.ok, true, JSON.stringify(a.violations));
  assert.equal(a.conclusionCoverage, 1);
});

test("前端 API 载荷按段落渲染 conclusion/supports，首段结论正确", () => {
  const r = simplifyDocument(apiDoc, opts);
  assert.equal(r.frontend.schema, "simplified-doc/v1");
  assert.equal(r.frontend.paragraphs.length, 10);
  assert.ok(r.frontend.paragraphs.every((p) => p.conclusion.trim() && Array.isArray(p.supports)));
  assert.equal(
    r.frontend.paragraphs[0].conclusion,
    "创建订单接口必须保证幂等（同样的请求发多次，结果都一样）。"
  );
  // 渲染顺序：每段结论先于支撑出现在定稿文本里
  for (const p of r.hierarchy.paragraphs) {
    const ci = r.simplifiedText.indexOf(p.conclusion.text.slice(0, 8));
    const si = p.supports.length ? r.simplifiedText.indexOf(p.supports[0].text.slice(0, 8)) : -1;
    if (si >= 0) assert.ok(ci <= si);
  }
});

test("旧 outline 只有全文一个结论，段落结论覆盖率 1/N（拉平复现）", () => {
  const l = legacySimplifyDocument(apiDoc, opts);
  assert.equal(l.hierarchy.mode, "global-first-outline");
  assert.equal(l.hierarchy.paragraphCount, 10);
  assert.ok(l.hierarchy.conclusionCoverage < 0.2);
  assert.equal(l.gates.hierarchyConclusionFirst, false);
});

// ---------- 两个除法指标与第三个维度 ----------
test("指标算式严格等于题面除法：平均句长=总字数/句数，生僻词占比=生僻词数/总词数", () => {
  const text = "幂等。幂等。";
  assert.equal(countSentences(text), 2);
  assert.equal(countChars(text), 6);
  const m = readabilityMetrics(text, { rareWords: ["幂等"] });
  assert.equal(m.avgSentenceLen, 6 / 2);
  assert.equal(m.wordCount, 2);
  assert.equal(m.rareCount, 2);
  assert.equal(m.rareWordRatio, 2 / 2);
});

test("分词：词典最大匹配 + 单字兜底 + 拉丁数字串成词", () => {
  assert.deepEqual(tokenizeWords("幂等 3 次", { lexicon: ["幂等"] }), ["幂等", "3", "次"]);
  const m = readabilityMetrics("接口返回 503 状态。", { rareWords: ["状态"] });
  assert.equal(m.wordCount >= 4, true);
});

test("智能句切不误伤文件名与小数", () => {
  assert.deepEqual(splitIntoSentences("见 rollback.mjs 与 3.14 版本。"), ["见 rollback.mjs 与 3.14 版本。"]);
});

test("端到端评估报告：全部门槛通过，且旧路线复现事故", async () => {
  const { evaluate } = await import("../eval/evaluate.mjs");
  const report = evaluate();
  assert.equal(report.allGatesPassed, true, JSON.stringify(report.gates, null, 1));
  assert.deepEqual(Object.keys(report.gates).sort(), [
    "avgLenReductionMin",
    "balancedAllDocsPass",
    "determinismReplay",
    "legacyRouteReproducesIncident",
    "rareRatioImproved",
    "storyContracts",
    "termClassification",
  ].sort());
  const api = report.docs.find((d) => d.name === "api-doc.md");
  assert.ok(api.balanced.metrics.before.avgSentenceLen > 35);
  assert.ok(api.balanced.metrics.after.avgSentenceLen < 26);
  assert.ok(api.avgLenReduction >= 0.15);
  assert.equal(api.balanced.logic.connectiveRetention, 1);
  assert.equal(api.balanced.logic.positionViolations, 0);
  assert.equal(api.balanced.logic.protectedTermOk, true);
  assert.equal(api.balanced.logic.hierarchyCoverage, 1);
  // 旧路线两个旧指标更好看，但第三维度翻车
  assert.ok(api.legacy.metrics.after.avgSentenceLen <= api.balanced.metrics.after.avgSentenceLen + 1);
  assert.equal(api.legacy.logic.protectedTermOk, false);
  assert.ok(api.legacy.logic.connectiveRetention < 1);
});

// ---------- 服务端版本表链路 ----------
test("版本表保留 v1 原文与 v2 简化稿，v2 挂 parentVersion，API 可读回", () => {
  const store = createVersionStore();
  const { result, versions } = simplifyAndStore(store, "doc-1024", apiDoc, opts);
  assert.equal(store.rows.length, 2);
  assert.equal(versions[0].version, 1);
  assert.equal(versions[0].kind, "original");
  assert.equal(versions[0].text, apiDoc);
  assert.equal(versions[1].version, 2);
  assert.equal(versions[1].parentVersion, 1);
  assert.equal(versions[1].text, result.simplifiedText);
  assert.equal(result.pass, true);
  const latest = readDocumentApi(store, "doc-1024");
  assert.equal(latest.version, 2);
  assert.equal(latest.kind, "simplified");
  assert.equal(latest.blocks.length, 10);
  const v1 = readDocumentApi(store, "doc-1024", 1);
  assert.equal(v1.kind, "original");
  assert.equal(v1.text, apiDoc);
  assert.equal(readDocumentApi(store, "missing"), null);
});

test("版本表链路确定性：两份独立存储产出同一 v2 文本", () => {
  const a = simplifyAndStore(createVersionStore(), "d", runbookDoc, opts).versions[1].text;
  const b = simplifyAndStore(createVersionStore(), "d", runbookDoc, opts).versions[1].text;
  assert.equal(a, b);
});

test("写库门槛：requirePass 时不合格的简化稿不进版本表", () => {
  const okStore = createVersionStore();
  const ok = simplifyAndStore(okStore, "d", apiDoc, { ...opts, requirePass: true });
  assert.equal(ok.stored, true);
  assert.equal(ok.versions.length, 2);

  const badStore = createVersionStore();
  const rejected = commitSimplifiedVersion(badStore, "d", {
    pass: false,
    simplifiedText: "短而散的文本。",
    gates: { connectiveRetention: false, protectedTermIntegrity: false },
  });
  assert.equal(rejected.stored, false);
  assert.deepEqual(rejected.reasons?.length ? rejected.reasons.sort() : rejected.reasons, ["connectiveRetention", "protectedTermIntegrity"]);
  assert.equal(badStore.rows.length, 0);

  // simplifyAndStore + requirePass：正常语料照常写 v2
  const store2 = createVersionStore();
  const r2 = simplifyAndStore(store2, "d", runbookDoc, { ...opts, requirePass: true });
  assert.equal(r2.stored, true);
  assert.equal(store2.rows.length, 2);
});
