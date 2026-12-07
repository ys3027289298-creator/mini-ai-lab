// simplify 三起事故的故事级核验：不依赖测试框架，直接跑契约并写
// artifacts/simplify-verification.json。运行：node simplify/verify.mjs
// 任一项失败则进程退出码 1（verify.sh 会因此中止）。无随机、无时钟。

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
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
  keepNumbers,
  outline,
} from "./src/simplify.mjs";
import {
  simplifyDocument,
  legacySimplifyDocument,
  createVersionStore,
  simplifyAndStore,
  readDocumentApi,
} from "./src/pipeline.mjs";
import { evaluate } from "./eval/evaluate.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const FX = join(HERE, "fixtures");
const OUT = resolve(ROOT, "artifacts", "simplify-verification.json");

const corpus = JSON.parse(readFileSync(join(FX, "corpus.json"), "utf8"));
const apiDoc = readFileSync(join(FX, "api-doc.md"), "utf8");
const runbookDoc = readFileSync(join(FX, "runbook.md"), "utf8");
const routeOpts = {
  termTable: corpus.termTable,
  protectAt: corpus.protectAt,
  maxLen: corpus.maxLen,
  glossProtected: corpus.glossProtected,
  rareWords: corpus.rareWords,
};

const checks = [];
function check(id, name, fn) {
  try {
    const detail = fn() ?? "";
    checks.push({ id, name, ok: true, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
    console.log(`  ✓ ${id} ${name}`);
  } catch (e) {
    checks.push({ id, name, ok: false, detail: e.message });
    console.log(`  ✗ ${id} ${name}\n      ${e.message}`);
  }
}

console.log("== simplify 故事级核验 ==");

// ---------- 0. 既有 API 行为不回归 ----------
check("reg-01", "旧 splitLong 短句原样返回", () => {
  assert.deepEqual(splitLong("abc。"), ["abc。"]);
});
check("reg-02", "旧 splitLong 逗号长句被拆开且每句不过长", () => {
  const r = splitLong("一，二，三，四，五，六", { maxLen: 5 });
  assert.ok(r.length > 1);
  assert.ok(r.every((s) => s.length <= 8), JSON.stringify(r));
});
check("reg-03", "replaceTerms 单现术语保持旧契约", () => {
  assert.equal(replaceTerms("用 API 调", { API: "接口" }).text, "用 接口 调");
  assert.deepEqual(replaceTerms("用 API", { API: "接口" }).used, ["API"]);
  assert.deepEqual(replaceTerms("abc", { API: "x" }).used, []);
});
check("reg-04", "outline 与 keepNumbers 旧契约不变", () => {
  assert.equal(outline("结论。细节一。细节二。").summary, "结论。");
  assert.equal(outline("结论。细节。").details.length, 1);
  assert.equal(keepNumbers("共 3 项", "一共 3 个").ok, true);
  assert.deepEqual(keepNumbers("共 3 项", "共几个").lost, ["3"]);
});
check("reg-05", "英文句点不把 rollback.mjs / 3.14 误切", () => {
  assert.deepEqual(splitIntoSentences("脚本见 rollback.mjs 第 3.14 节。"), ["脚本见 rollback.mjs 第 3.14 节。"]);
  assert.deepEqual(splitIntoSentences("run rollback.mjs."), ["run rollback.mjs."]);
});

// ---------- 1. 事故一：切分不能丢连接词、切点不能落在配对连接词之前 ----------
const causal = "因为上游服务超时，所以客户端会自动重试三次，最多重试五次。";
check("inc1-01", "连接词位置可被定位（因为@0、所以@9）", () => {
  const hits = findConnectives(causal);
  const yin = hits.find((h) => h.word === "因为");
  const suo = hits.find((h) => h.word === "所以");
  assert.ok(yin && yin.start === 0, JSON.stringify(hits.map((h) => [h.word, h.start])));
  assert.ok(suo && suo.atClauseStart && suo.pairRole === "partner");
});
check("inc1-02", "位置判据裁决旧贪心断口为 split-paired-connective", () => {
  const hits = findConnectives(causal);
  const commaAt = causal.indexOf("，");
  const v = judgeCut(causal, commaAt, { connectives: hits });
  assert.ok(v.violations.some((x) => x.kind === "split-paired-connective"), JSON.stringify(v));
});
check("inc1-03", "无配对前项时，句首连接词允许携带断句", () => {
  const s = "请求超时，所以服务端会重试三次。";
  const commaAt = s.indexOf("，");
  const v = judgeCut(s, commaAt);
  assert.equal(v.ok, true, JSON.stringify(v.violations));
  assert.equal(v.carried, "所以");
});
check("inc1-04", "逻辑优先切分把因为…所以留在同一句，宁可超长", () => {
  const r = splitLong(causal, { maxLen: 12, policy: "logic" });
  assert.deepEqual(r, ["因为上游服务超时，所以客户端会自动重试三次。", "最多重试五次。"]);
  assert.ok(r[0].length > 12, "配对句应保留超长");
});
check("inc1-05", "旧贪心切分在配对断口下刀（事故路径可复现）", () => {
  const r = splitLongLegacy(causal, { maxLen: 12 });
  assert.deepEqual(r, ["因为上游服务超时。", "所以客户端会自动重试三次。", "最多重试五次。"]);
  const detail = splitLongDetailed(causal, { maxLen: 12, policy: "length" });
  assert.ok(detail.cuts.some((c) => (c.violations ?? []).some((v) => v.kind === "split-paired-connective")));
});
check("inc1-06", "旧路线端到端把因果句改成 A。B（连接词被删）", () => {
  const legacy = legacySimplifyDocument(causal, { termTable: {}, maxLen: 12 });
  assert.ok(!legacy.simplifiedText.includes("因为"), legacy.simplifiedText);
  assert.ok(!legacy.simplifiedText.includes("所以"), legacy.simplifiedText);
  assert.ok(legacy.droppedConnectives.length >= 2);
  assert.equal(legacy.gates.connectiveRetention, false);
});
check("inc1-07", "修复管线端到端保留因果连接词且位置门槛全过", () => {
  const r = simplifyDocument(causal, { termTable: {}, maxLen: 12 });
  assert.ok(r.simplifiedText.includes("因为") && r.simplifiedText.includes("所以"));
  assert.equal(r.pass, true, JSON.stringify(r.gates));
  assert.equal(r.logic.pairedBreaks.length, 0);
});
check("inc1-08", "依附从句「而不是」不被切成残句", () => {
  const s = "接口要靠幂等挡住重复请求，而不是靠调用方自觉。";
  const r = splitLong(s, { maxLen: 16, policy: "logic" });
  assert.ok(r.join("").includes("而不是靠调用方自觉"), JSON.stringify(r));
  assert.ok(!r.some((x) => x.startsWith("而不是")));
});
check("inc1-09", "括号注释内的逗号不会被切分器切断", () => {
  const s = "创建订单接口必须保证幂等（同样的请求发多次，结果都一样）。";
  const r = splitLong(s, { maxLen: 20, policy: "logic" });
  assert.deepEqual(r, [s]);
  assert.ok(r[0].includes("幂等（同样的请求发多次，结果都一样）"));
});
check("inc1-10", "同一文档重放两次切分结果完全一致（无随机性）", () => {
  const a = splitLongDetailed(apiDoc, { maxLen: 32, policy: "logic" });
  const b = splitLongDetailed(apiDoc, { maxLen: 32, policy: "logic" });
  assert.deepEqual(a.sentences, b.sentences);
  const d1 = simplifyDocument(apiDoc, routeOpts);
  const d2 = simplifyDocument(apiDoc, routeOpts);
  assert.equal(JSON.stringify(d1), JSON.stringify(d2));
});

// ---------- 2. 事故二：术语按全文出现次数分两类 ----------
check("inc2-01", "频率分类：2 次以上保护、单次可换、零次缺席", () => {
  const plan = classifyTerms(apiDoc, corpus.termTable, { protectAt: 2 });
  const by = Object.fromEntries(plan.map((t) => [t.from, t]));
  assert.equal(by["幂等"].action, "protect");
  assert.ok(by["幂等"].count >= 2);
  assert.equal(by["背压"].count, 1);
  assert.equal(by["背压"].action, "replace");
  assert.equal(by["快照"].action, "absent");
});
check("inc2-02", "默认 replaceTerms 只换单现词、保护复用词", () => {
  const text = "幂等是约束条件。重试时还要校验幂等。";
  const r = replaceTerms(text, { 幂等: "重复执行结果一样" });
  assert.equal(r.text, text, "被保护术语原样保留");
  assert.deepEqual(r.used, []);
  assert.equal(r.protected[0].from, "幂等");
  const single = replaceTerms("这个词只出现一次，比如熔断。", { 熔断: "故障自动断开" });
  assert.ok(single.text.includes("故障自动断开"));
  assert.deepEqual(single.used, ["熔断"]);
});
check("inc2-03", "旧 replaceTermsLegacy 无差别全换（事故二复现）", () => {
  const text = "幂等是约束。幂等还要被后文引用。";
  const r = replaceTermsLegacy(text, { 幂等: "重复执行结果一样" });
  assert.ok(!r.text.includes("幂等"));
  assert.equal((r.text.match(/重复执行结果一样/g) ?? []).length, 2);
});
check("inc2-04", "修复管线：背压单次被换成通俗说法，幂等 7 次全保留且只注释一次", () => {
  const r = simplifyDocument(apiDoc, routeOpts);
  assert.ok(r.simplifiedText.includes("下游限速"));
  assert.ok(!r.simplifiedText.includes("背压"), "唯一一次背压应被替换");
  const idemBefore = corpus.termTable["幂等"] ? (apiDoc.match(/幂等/g) ?? []).length : 0;
  const idemAfter = (r.simplifiedText.match(/幂等/g) ?? []).length;
  assert.ok(idemAfter >= idemBefore, `幂等出现次数 ${idemBefore} -> ${idemAfter}`);
  assert.equal(r.termActions.glossed.filter((g) => g.from === "幂等").length, 1);
  assert.ok(r.logic.termIntegrity.ok);
});
check("inc2-05", "旧路线把被引用术语全部换掉，术语完整性审计失败", () => {
  const l = legacySimplifyDocument(apiDoc, routeOpts);
  assert.equal(l.logic.termIntegrity.ok, false);
  assert.ok(l.simplifiedText.includes("同样的请求发多次"));
  assert.equal(l.gates.protectedTermIntegrity, false);
});
check("inc2-06", "runbook 中单次术语快照可换、两次灰度受保护", () => {
  const r = simplifyDocument(runbookDoc, routeOpts);
  assert.ok(r.simplifiedText.includes("备份副本"));
  assert.ok((r.simplifiedText.match(/灰度/g) ?? []).length >= 2);
  assert.equal(r.pass, true);
});

// ---------- 3. 事故三：分级在生成时定，每段第一句是结论 ----------
check("inc3-01", "structureParagraph 字符串：第一句为结论，其余为支撑且保序", () => {
  const p = structureParagraph("结论句。支撑一。支撑二。");
  assert.equal(p.conclusion.text, "结论句。");
  assert.deepEqual(p.supports.map((s) => s.text), ["支撑一。", "支撑二。"]);
  assert.deepEqual(p.blocks.map((b) => b.role), ["conclusion", "support", "support"]);
});
check("inc3-02", "对象构造器结论恒在首位（生成时布局契约）", () => {
  const p = structureParagraph({ conclusion: "重点。", details: ["细节甲。", "细节乙。"] });
  assert.equal(p.blocks[0].role, "conclusion");
  assert.equal(p.blocks[0].text, "重点。");
  assert.equal(p.blocks[1].text, "细节甲。");
});
check("inc3-03", "整份夹具每个段落都有结论且位于第一块，审计通过", () => {
  const h = hierarchizeDocument(apiDoc);
  assert.equal(h.paragraphs.length, 10);
  const a = auditHierarchy(h);
  assert.equal(a.ok, true, JSON.stringify(a.violations));
  assert.equal(a.conclusionCoverage, 1);
});
check("inc3-04", "前端载荷按段落给 conclusion/supports，接口可直接渲染", () => {
  const r = simplifyDocument(apiDoc, routeOpts);
  assert.equal(r.frontend.schema, "simplified-doc/v1");
  assert.equal(r.frontend.paragraphs.length, 10);
  assert.ok(r.frontend.paragraphs.every((p) => p.conclusion.trim() && Array.isArray(p.supports)));
  assert.equal(r.frontend.paragraphs[0].conclusion, "创建订单接口必须保证幂等（同样的请求发多次，结果都一样）。");
});
check("inc3-05", "旧 outline 只有全文一个结论，段落覆盖率 1/N（拉平复现）", () => {
  const l = legacySimplifyDocument(apiDoc, routeOpts);
  assert.equal(l.hierarchy.mode, "global-first-outline");
  assert.ok(l.hierarchy.conclusionCoverage < 0.2);
  assert.equal(l.gates.hierarchyConclusionFirst, false);
});

// ---------- 4. 指标公式、数字保留、评估总门槛、版本表架构 ----------
check("metric-01", "两个指标严格按除法口径计算", () => {
  const text = "幂等。幂等。";
  const m = readabilityMetrics(text, { rareWords: ["幂等"] });
  assert.equal(m.sentenceCount, 2);
  assert.equal(m.charCount, 6); // 幂等。幂等。= 6 个非空白字符
  assert.equal(m.avgSentenceLen, 3);
  assert.equal(m.wordCount, 2);
  assert.equal(m.rareCount, 2);
  assert.equal(m.rareWordRatio, 1);
});
check("metric-02", "修复路线在两份语料上平均句长均明显下降且生僻词占比不反弹", () => {
  const report = evaluate();
  for (const d of report.docs) {
    assert.ok(d.avgLenReduction >= corpus.gates.minAvgLenReductionRatio, `${d.name} 降幅 ${d.avgLenReduction}`);
    assert.ok(d.rareImproved, `${d.name} 生僻词占比未下降`);
  }
});
check("metric-03", "evaluate() 全部门槛通过（含三故事契约与旧路线复现）", () => {
  const report = evaluate();
  assert.equal(report.allGatesPassed, true, JSON.stringify(report.gates));
});
check("metric-04", "关键数字在简化后一个不丢", () => {
  const r = simplifyDocument(apiDoc, routeOpts);
  assert.equal(r.logic.numbers.ok, true, JSON.stringify(r.logic.numbers.lost));
  const expected = ["3", "1", "5", "3", "50", "20", "30", "503", "30", "200", "500", "100", "3", "5", "1", "2", "4", "60", "20", "30"];
  for (const n of expected) assert.ok(r.simplifiedText.includes(n), `数字 ${n} 丢失`);
});
check("arch-01", "版本表同时保留改写前 v1 与改写后 v2，v2 挂 parentVersion", () => {
  const store = createVersionStore();
  const { versions } = simplifyAndStore(store, "doc-1024", apiDoc, routeOpts);
  assert.equal(store.rows.length, 2);
  assert.equal(versions[0].version, 1);
  assert.equal(versions[0].kind, "original");
  assert.equal(versions[1].version, 2);
  assert.equal(versions[1].parentVersion, 1);
  assert.equal(versions[0].text, apiDoc);
  assert.ok(versions[1].pass === true);
  const api = readDocumentApi(store, "doc-1024");
  assert.equal(api.version, 2);
  assert.equal(api.blocks.length, 10);
  const v1 = readDocumentApi(store, "doc-1024", 1);
  assert.equal(v1.kind, "original");
  assert.equal(v1.text, apiDoc);
});
check("arch-02", "同一文档两次入库的简化稿逐字一致（确定性写入）", () => {
  const s1 = createVersionStore();
  const s2 = createVersionStore();
  const a = simplifyAndStore(s1, "d", apiDoc, routeOpts).versions[1].text;
  const b = simplifyAndStore(s2, "d", apiDoc, routeOpts).versions[1].text;
  assert.equal(a, b);
});

// ---------- 输出证据 ----------
const passed = checks.filter((c) => c.ok).length;
const failed = checks.length - passed;
const report = {
  tool: "simplify/verify.mjs",
  total: checks.length,
  passed,
  failed,
  allPassed: failed === 0,
  checks,
};
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(report, null, 2) + "\n", "utf8");
console.log(`\n核验 ${passed}/${checks.length} 通过，证据写入 ${OUT}`);
if (failed > 0) {
  console.error(`simplify verify: ${failed} 项失败`);
  process.exit(1);
}
