// outline 反馈任务的回归测试：三起客诉事故的修复契约 + 两条路线指标门槛。
// 运行：node --test outline/test/ （或仓库根 npm test）
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  build,
  numbering,
  flatten,
  parseDocument,
  parseMarkdown,
  legacyParse,
  validateConformance,
  splitBodyNumber,
  reinitExpandedState,
  initExpandedState,
  defaultExpandedKeys,
  isDeterministic,
} from "../src/outline.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, "..", "fixtures");
const readFixture = (name) => readFileSync(join(FIX, name), "utf8");

const apiText = readFixture("api-doc.md");
const deployText = readFixture("deploy-guide.md");
const logText = readFixture("changelog.md");
const numText = readFixture("numbered-manual.md");

// ---------- 既有 API 行为保持不变 ----------
test("既有 build/numbering/flatten 行为不回归", () => {
  const marks = [
    { level: 1, title: "A" },
    { level: 2, title: "A1" },
    { level: 2, title: "A2" },
    { level: 1, title: "B" },
  ];
  const tree = build(marks);
  assert.equal(tree.length, 2);
  assert.equal(tree[0].children.length, 2);
  assert.equal(tree[1].children.length, 0);
  const numbered = numbering(tree);
  assert.equal(numbered[0].children[0].no, "1.1");
  assert.deepEqual(numbered.map((n) => n.no), ["1", "2"]);
  assert.equal(flatten(numbered).length, 4);
});

test("build 对跳级 marks 补齐占位层级，真实节点不丢（可关 fillJumps 回到压缩挂载）", () => {
  const tree = build([
    { level: 1, title: "H1" },
    { level: 2, title: "H2" },
    { level: 4, title: "H4" },
    { level: 4, title: "H4b" },
  ]);
  const h2 = tree[0].children[0];
  assert.equal(h2.title, "H2");
  const ph = h2.children[0];
  assert.equal(ph.placeholder, true);
  assert.equal(ph.level, 3);
  assert.equal(ph.children[0].title, "H4");
  assert.equal(ph.children[1].title, "H4b");
  // 关闭补齐时保持旧的就近挂载行为（H4 直接作为 H2 子节点）
  const compressed = build([{ level: 1, title: "H1" }, { level: 2, title: "H2" }, { level: 4, title: "H4" }], { fillJumps: false });
  assert.equal(compressed[0].children[0].children[0].title, "H4");
  assert.equal(compressed[0].children[0].children[0].placeholder, undefined);
});

// ---------- 事故一：带冒号的标题 ----------
test("事故一：旧扫描在接口文档上只有 12 条，恰好漏掉 5 个冒号标题", () => {
  const legacy = legacyParse(apiText);
  assert.equal(legacy.flat.length, 12);
  const titles = new Set(legacy.flat.map((n) => n.title));
  for (const t of ["接口：获取用户信息", "接口：创建用户", "接口：更新用户", "接口：删除用户", "接口：查询订单列表"]) {
    assert.ok(!titles.has(t));
  }
});

test("事故一修复：宽容解析 17 节全进目录，5 个冒号标题以 list-bold 识别并留痕", () => {
  const r = parseDocument(apiText);
  assert.equal(r.flat.length, 17);
  assert.equal(r.stats.skippedCount, 0);
  const colon = r.flat.filter((n) => /[:：]/.test(n.title));
  assert.equal(colon.length, 5);
  assert.ok(colon.every((n) => n.source === "list-bold" && n.confidence === "inferred"));
  assert.equal(r.stats.inferredCount, 5);
  assert.ok(r.diagnostics.some((d) => d.kind === "inferred-title"));
});

test("带冒号的规范 ATX 标题直接识别，不因标点丢弃", () => {
  const r = parseDocument("# 接口文档\n\n## 鉴权：Bearer Token\n\n正文\n");
  assert.equal(r.flat.length, 2);
  assert.ok(r.flat.some((n) => n.title === "鉴权：Bearer Token" && n.source === "atx"));
});

test("边界：粗体后还有正文的列表标签不提升为标题", () => {
  const text = "# 文档\n\n- **参数说明**：`id` 是整数。\n- **返回示例**：{}\n\n## 真章节\n";
  const r = parseDocument(text);
  assert.deepEqual(r.flat.map((n) => n.title), ["文档", "真章节"]);
  assert.equal(r.stats.inferredCount, 0);
});

// ---------- 勾稽式与漏检率 ----------
test("勾稽式：目录条目 + 跳过条目 = 候选标题总数", () => {
  for (const text of [apiText, deployText, logText, numText]) {
    const r = parseDocument(text);
    assert.equal(r.invariant.holds, true);
    assert.equal(r.invariant.tocCount + r.invariant.skippedCount, r.invariant.ledgerTotal);
  }
});

test("strict 路线把非规范形态计入跳过台账并给出原因", () => {
  const r = parseDocument(logText, { strategy: "strict" });
  assert.equal(r.flat.length, 5); // 只放行 5 个规范 ATX
  assert.ok(r.skipped.some((s) => s.skipReason.startsWith("strict-policy:non-canonical:blockquote-atx")));
  assert.equal(r.invariant.holds, true);
});

// ---------- 事故二：跳级补齐 ----------
test("事故二：旧严格建树丢失 H2→H4 跳级节及其子节", () => {
  const legacy = legacyParse(deployText);
  const dropped = legacy.dropped.map((d) => d.title);
  for (const t of ["环境变量配置", "变量清单", "校验方式"]) assert.ok(dropped.includes(t));
});

test("事故二修复：补齐占位 H3，12 节全在且跳级节树深与层级对齐", () => {
  const r = parseDocument(deployText);
  assert.equal(r.flat.length, 12);
  assert.equal(r.stats.placeholderCount, 1);
  const jump = r.flat.find((n) => n.title === "环境变量配置");
  assert.ok(jump);
  assert.equal(jump.depth, jump.level - 1);
  const all = r.toc.flatMap(function walk(n) { return [n, ...(n.children ?? []).flatMap(walk)]; });
  const ph = all.find((n) => n.placeholder && n.level === 3);
  assert.ok(ph);
  assert.ok(ph.children.some((n) => n.title === "环境变量配置"));
});

test("连续跳两级补两个占位，且不丢任何标题", () => {
  const text = "# 根\n\n## 二级\n\n##### 五级跳\n\n###### 六级\n";
  const r = parseDocument(text);
  assert.equal(r.flat.length, 4);
  assert.equal(r.stats.placeholderCount, 2); // 补 H3、H4
  assert.ok(r.flat.some((n) => n.title === "五级跳"));
  assert.ok(r.flat.some((n) => n.title === "六级"));
});

test("strict 不补齐时跳级节进 skipped（level-jump）", () => {
  const r = parseDocument(deployText, { strategy: "strict" });
  assert.ok(r.skipped.some((s) => String(s.skipReason).includes("level-jump")));
  assert.ok(!r.flat.some((n) => n.title === "环境变量配置"));
});

// ---------- 事故三：引用块标题 ----------
test("事故三：旧扫描看不到引用块，9 个标题只列 5 个", () => {
  const legacy = legacyParse(logText);
  assert.equal(legacy.flat.length, 5);
});

test("事故三修复：引用块内 4 个标题全部识别且层级正确", () => {
  const r = parseDocument(logText);
  assert.equal(r.flat.length, 9);
  const quotes = r.flat.filter((n) => n.source === "blockquote-atx");
  assert.equal(quotes.length, 4);
  const byTitle = new Map(quotes.map((n) => [n.title, n]));
  assert.equal(byTitle.get("变更记录").level, 1);
  assert.equal(byTitle.get("v2.0.0（2026-11）").level, 2);
});

test("多层嵌套引用与引用内带冒号标题可识别", () => {
  const text = "# 文档\n\n> > # 嵌套：变更记录\n>\n> ## 嵌套节\n";
  const r = parseDocument(text);
  assert.ok(r.flat.some((n) => n.title === "嵌套：变更记录" && n.source === "blockquote-atx" && n.level === 1));
  assert.ok(r.flat.some((n) => n.title === "嵌套节" && n.level === 2));
});

// ---------- 代码围栏边界 ----------
test("代码围栏内的 # 注释不被当成标题", () => {
  const text = "# 真标题\n\n```js\n// # 不是标题\n# 注释也不是\n```\n\n## 真二级\n";
  const r = parseDocument(text);
  assert.deepEqual(r.flat.map((n) => n.title), ["真标题", "真二级"]);
});

// ---------- 编号以正文为准 ----------
test("编号：正文手写编号优先于层级自生成", () => {
  const r = parseDocument(numText);
  const noOf = new Map(r.flat.map((n) => [n.title, n.no]));
  assert.equal(noOf.get("准备工作"), "3");
  assert.equal(noOf.get("安装依赖"), "3.1");
  assert.equal(noOf.get("发布上线"), "5");
  assert.equal(noOf.get("灰度发布"), "5.1");
  assert.equal(noOf.get("验收"), "7");
  assert.equal(noOf.get("部署指南"), "1"); // 无手写编号才回退
});

test("splitBodyNumber 覆盖常见中英文编号", () => {
  assert.deepEqual(splitBodyNumber("3.1.2 安装"), { title: "安装", bodyNo: "3.1.2", bodyNoRaw: "3.1.2" });
  assert.equal(splitBodyNumber("1. 概述").bodyNo, "1");
  assert.equal(splitBodyNumber("2、背景").bodyNo, "2");
  assert.equal(splitBodyNumber("第三章 总体设计").bodyNo, "第三章");
  assert.equal(splitBodyNumber("第2节 流程").bodyNo, "第2节");
  assert.equal(splitBodyNumber("一、引言").bodyNo, "一");
  assert.equal(splitBodyNumber("（二）分类").bodyNo, "二");
  assert.equal(splitBodyNumber("普通标题").bodyNo, null);
});

// ---------- 确定性 ----------
test("同一份文档解析两次得到相同目录（确定性）", () => {
  for (const text of [apiText, deployText, logText, numText]) {
    assert.equal(isDeterministic(text), true);
    assert.deepEqual(parseDocument(text).flat, parseDocument(text).flat);
  }
});
test("parseMarkdown 是 parseDocument 的别名", () => {
  assert.equal(parseMarkdown, parseDocument);
});

// ---------- 规范校验（对照路线） ----------
test("validateConformance 对三份事故文档给出精确违规与修复建议", () => {
  assert.equal(validateConformance(apiText).counts["list-title-as-item"], 5);
  assert.equal(validateConformance(deployText).counts["level-jump"], 1);
  assert.equal(validateConformance(logText).counts["blockquote-heading"], 4);
  const num = validateConformance(numText);
  assert.equal(num.blocked, false);
  assert.equal(num.violations.length, 0);
  assert.ok(validateConformance(deployText).violations[0].fix.includes("补齐"));
});

// ---------- 侧边栏展开状态 ----------
test("侧边栏初始展开默认前两层分支", () => {
  const toc = [
    { title: "A", children: [{ title: "A1", children: [{ title: "A1a", children: [{ title: "A1a1", children: [] }] }] }] },
    { title: "B", children: [] },
  ];
  assert.deepEqual(initExpandedState(toc, { maxDepth: 2 }).expandedKeys.sort(), ["0", "0/0"]);
  assert.deepEqual(defaultExpandedKeys(toc, { maxDepth: 3 }).sort(), ["0", "0/0", "0/0/0"]);
});

test("reinitExpandedState 保留合法旧 key、补默认、丢弃失效 key", () => {
  const toc = [{ title: "A", children: [{ title: "A1", children: [] }] }];
  const s = reinitExpandedState(toc, ["0/0", "dead-key"], { maxDepth: 1 });
  assert.ok(s.kept.includes("0/0"));
  assert.deepEqual(s.removed, ["dead-key"]);
  assert.ok(s.expandedKeys.includes("0"));
});

test("跳级文档按新目录初始化时占位链展开，跳级节可在侧边栏露出", () => {
  const toc = parseDocument(deployText).toc;
  const s = reinitExpandedState(toc, [], { maxDepth: 3 });
  assert.ok(s.expandedKeys.includes("0/1/0")); // 部署步骤(0/1) 下的占位 H3
});

// ---------- 端到端：评估门槛 ----------
test("两路线指标：宽容路线完整率 100% 且全部焦点误差≤20%、确定性通过", async () => {
  const { evaluate } = await import("../eval/evaluate.mjs");
  const report = evaluate();
  assert.equal(report.allGatesPassed, true);
  assert.equal(report.chosenStrategy, "tolerant-log");
  assert.equal(report.strategies["tolerant-log"].firstPassCompleteness, 1);
  assert.equal(report.strategies["strict-validate"].recovered, 34);
  assert.equal(report.strategies["strict-validate"].firstPassCompleteness, Number((34 / 46).toFixed(4)));
  for (const [k, f] of Object.entries(report.focusRates)) {
    assert.ok(f.rate <= 0.2, `${k} 误差率 ${f.rate}`);
  }
  assert.equal(report.generatedRobustness.determinismFailures.length, 0);
});
