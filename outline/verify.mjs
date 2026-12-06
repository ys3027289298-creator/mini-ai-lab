// outline 任务的故事级核验：复现三起客诉事故、验证修复契约与量化门槛，
// 写出 artifacts/outline-verification.json；任一检查失败则非 0 退出。
// 一键运行：bash verify.sh（先跑全仓 node --test，再跑本脚本）
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";
import {
  build,
  numbering,
  parseDocument,
  legacyParse,
  validateConformance,
  reinitExpandedState,
  isDeterministic,
} from "./src/outline.mjs";
import { evaluate } from "./eval/evaluate.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const FIX = join(HERE, "fixtures");
const read = (name) => readFileSync(join(FIX, name), "utf8");

const checks = [];
function check(name, fn) {
  try {
    const value = fn() ?? null;
    checks.push({ name, ok: true, value });
    console.log(`  PASS  ${name}`);
  } catch (err) {
    checks.push({ name, ok: false, error: err?.message ?? String(err) });
    console.log(`  FAIL  ${name}\n        ${err?.message ?? err}`);
  }
}

const apiText = read("api-doc.md");
const deployText = read("deploy-guide.md");
const logText = read("changelog.md");
const numText = read("numbered-manual.md");

console.log("== outline 故事级核验 ==");

// ---- 事故一：接口文档 17 节 / 旧目录 12 / 5 个带冒号标题丢失 ----
check("事故一复现：旧行首#扫描在接口文档上只列出 12 条", () => {
  const legacy = legacyParse(apiText);
  assert.equal(legacy.flat.length, 12);
  return { legacyToc: legacy.flat.length };
});
check("事故一复现：旧目录恰好漏掉 5 个带冒号的节标题", () => {
  const legacyTitles = new Set(legacyParse(apiText).flat.map((n) => n.title));
  const missing = ["接口：获取用户信息", "接口：创建用户", "接口：更新用户", "接口：删除用户", "接口：查询订单列表"];
  for (const t of missing) assert.ok(!legacyTitles.has(t), `旧目录不应有 ${t}`);
  assert.equal(missing.length, 5);
  return { missing };
});
check("修复一：宽容解析后接口文档 17 节全部进目录", () => {
  const r = parseDocument(apiText);
  assert.equal(r.flat.length, 17);
  assert.equal(r.stats.skippedCount, 0);
  return { toc: r.flat.length, skipped: r.skipped.length };
});
check("修复一：5 个带冒号标题全部识别为 list-bold 并留痕（inferred）", () => {
  const r = parseDocument(apiText);
  const colon = r.flat.filter((n) => /[:：]/.test(n.title));
  assert.equal(colon.length, 5);
  assert.ok(colon.every((n) => n.source === "list-bold" && n.confidence === "inferred"));
  assert.equal(r.stats.inferredCount, 5);
  // 每条提升都有诊断记录，可查出“漏在哪/为何收”
  assert.ok(r.diagnostics.some((d) => d.kind === "inferred-title" && d.detail.includes("接口：获取用户信息")));
  return { colonTitles: colon.map((n) => n.title) };
});
check("边界：正文里的粗体标签（粗体后还有正文）不被误提升为标题", () => {
  const r = parseDocument(apiText);
  const titles = r.flat.map((n) => n.title);
  assert.ok(!titles.includes("参数说明"));
  assert.ok(!titles.includes("返回示例"));
});

// ---- 勾稽式：目录条目 + 跳过条目 = 原文标题数 ----
for (const [id, text] of [["api-doc", apiText], ["deploy-guide", deployText], ["changelog", logText], ["numbered-manual", numText]]) {
  check(`勾稽式成立：${id} 目录条目 + 跳过条目 = 候选标题总数`, () => {
    const r = parseDocument(text);
    assert.equal(r.invariant.tocCount + r.invariant.skippedCount, r.invariant.ledgerTotal);
    assert.equal(r.invariant.holds, true);
    return r.invariant;
  });
}

// ---- 事故二：部署手册 H2 直跳 H4，严格建树整段丢失；补齐后不丢 ----
check("事故二复现：旧严格建树丢掉跳级节及其子节（3 条）", () => {
  const legacy = legacyParse(deployText);
  const dropped = legacy.dropped.map((d) => d.title);
  for (const t of ["环境变量配置", "变量清单", "校验方式"]) assert.ok(dropped.includes(t), `应丢失 ${t}`);
  assert.equal(legacy.flat.length, 9);
  return { dropped };
});
check("修复二：跳级补齐后部署手册 12 节全在，且插入 1 个占位 H3", () => {
  const r = parseDocument(deployText);
  assert.equal(r.flat.length, 12);
  assert.equal(r.stats.placeholderCount, 1);
  const jump = r.flat.find((n) => n.title === "环境变量配置");
  assert.ok(jump);
  // 补齐后树深与声明层级对齐：H4 → depth 3（H1 在 depth0）
  assert.equal(jump.depth, jump.level - 1);
  // 占位节点确实在树里且包着跳级节
  const ph = r.toc.flatMap(function walk(n) { return [n, ...(n.children ?? []).flatMap(walk)]; }).find((n) => n.placeholder && n.level === 3);
  assert.ok(ph, "应存在占位 H3");
  assert.ok(ph.children.some((n) => n.title === "环境变量配置"));
  return { placeholders: r.stats.placeholderCount, jumpDepth: jump.depth };
});
check("对照路线 strict 不补齐时跳级节进跳过台账并带原因", () => {
  const r = parseDocument(deployText, { strategy: "strict" });
  const reasons = r.skipped.map((s) => s.skipReason).join(" ");
  assert.ok(reasons.includes("level-jump"));
  assert.ok(!r.flat.some((n) => n.title === "环境变量配置"));
});

// ---- 事故三：变更记录整章在引用块里 ----
check("事故三复现：旧行首#扫描看不到引用块，9 个标题只列 5 个", () => {
  const legacy = legacyParse(logText);
  assert.equal(legacy.flat.length, 5);
  const titles = new Set(legacy.flat.map((n) => n.title));
  for (const t of ["变更记录", "v2.0.0（2026-11）", "v1.9.0（2026-10）", "v1.8.0（2026-09）"]) {
    assert.ok(!titles.has(t), `旧目录不应有引用章标题 ${t}`);
  }
  return { legacyToc: legacy.flat.length };
});
check("修复三：引用块内 4 个标题全部识别，来源与层级正确", () => {
  const r = parseDocument(logText);
  assert.equal(r.flat.length, 9);
  const quotes = r.flat.filter((n) => n.source === "blockquote-atx");
  assert.equal(quotes.length, 4);
  const byTitle = new Map(quotes.map((n) => [n.title, n]));
  assert.equal(byTitle.get("变更记录").level, 1);
  assert.equal(byTitle.get("v2.0.0（2026-11）").level, 2);
  assert.equal(byTitle.get("v1.8.0（2026-09）").level, 2);
  return { quoteTitles: quotes.map((n) => `${n.title}@H${n.level}`) };
});

// ---- 编号以正文为准 ----
check("编号：手写编号与层级自生成不一致时，目录采用正文编号", () => {
  const r = parseDocument(numText);
  const noOf = new Map(r.flat.map((n) => [n.title, n.no]));
  assert.equal(noOf.get("准备工作"), "3");        // 旧自生成会是 1.1
  assert.equal(noOf.get("安装依赖"), "3.1");      // 旧自生成会是 1.1.1
  assert.equal(noOf.get("配置环境"), "3.2");
  assert.equal(noOf.get("发布上线"), "5");
  assert.equal(noOf.get("灰度发布"), "5.1");
  assert.equal(noOf.get("全量发布"), "5.2");
  assert.equal(noOf.get("验收"), "7");
  assert.equal(noOf.get("部署指南"), "1");        // 正文无编号才回退层级生成
  return Object.fromEntries(r.flat.map((n) => [n.title, n.no]));
});
check("编号兼容：旧 marks 无正文编号时 numbering 仍按层级生成 1.1", () => {
  const marks = [
    { level: 1, title: "A" },
    { level: 2, title: "A1" },
    { level: 2, title: "A2" },
    { level: 1, title: "B" },
  ];
  const numbered = numbering(build(marks));
  assert.equal(numbered[0].no, "1");
  assert.equal(numbered[0].children[0].no, "1.1");
  assert.equal(numbered[0].children[1].no, "1.2");
  assert.deepEqual(numbered.map((n) => n.no), ["1", "2"]);
});
check("编号风格：中文/括号/单级序号都能从正文拆出", () => {
  const r = parseDocument("# 文档\n\n## 第四章 总体设计\n\n### （二）分类\n\n## 一、引言\n");
  const noOf = new Map(r.flat.map((n) => [n.title, n.no]));
  assert.equal(noOf.get("总体设计"), "第四章");
  assert.equal(noOf.get("分类"), "二");
  assert.equal(noOf.get("引言"), "一");
});

// ---- 宽容边界：代码围栏内的 # 不是标题 ----
check("边界：代码围栏内的 # 注释不进目录", () => {
  const text = "# 真标题\n\n```bash\n# 这是注释\n## 也是注释\n```\n\n## 真二级\n";
  const r = parseDocument(text);
  assert.deepEqual(r.flat.map((n) => n.title), ["真标题", "真二级"]);
});

// ---- 确定性：同一份文档解析两次得到同样的目录 ----
for (const [id, text] of [["api-doc", apiText], ["deploy-guide", deployText], ["changelog", logText], ["numbered-manual", numText]]) {
  check(`确定性：${id} 解析两次投影深相等`, () => {
    assert.equal(isDeterministic(text), true);
    const a = parseDocument(text);
    const b = parseDocument(text);
    assert.deepEqual(a.flat, b.flat);
  });
}

// ---- 侧边栏展开状态按新目录重新初始化 ----
check("侧边栏：reinit 保留合法旧 key、补默认、丢弃失效 key", () => {
  const toc = [
    { title: "A", children: [{ title: "A1", children: [{ title: "A1a", children: [] }] }] },
    { title: "B", children: [] },
  ];
  const s = reinitExpandedState(toc, ["0/0/0", "9/9"], { maxDepth: 2 });
  assert.ok(s.kept.includes("0/0/0"));       // 用户手动展开的叶子路径仍合法
  assert.deepEqual(s.removed, ["9/9"]);      // 失效 key 丢弃
  assert.ok(s.expandedKeys.includes("0"));   // 默认展开顶层
  assert.ok(s.expandedKeys.includes("0/0")); // 默认展开二级
  return s;
});
check("侧边栏：跳级文档用 maxDepth:3 的默认策略展开占位链，跳级节可见", () => {
  const toc = parseDocument(deployText).toc;
  const s = reinitExpandedState(toc, [], { maxDepth: 3 });
  // 路径：0=部署手册, 0/1=部署步骤, 0/1/0=占位H3
  assert.ok(s.expandedKeys.includes("0/1/0"), "占位 H3 应默认展开");
  return { expandedKeys: s.expandedKeys };
});

// ---- 两路线指标与门槛（复用 eval 语料） ----
const evalReport = evaluate();
check("评估：三项焦点误差率与冒号焦点误差率均不超过 20%", () => {
  for (const k of ["jump", "quote", "numbering", "colon"]) {
    const f = evalReport.focusRates[k];
    assert.ok(f.rate <= 0.2, `${k} 误差率 ${f.rate} 超过 0.2`);
  }
  return Object.fromEntries(Object.entries(evalReport.focusRates).map(([k, f]) => [k, `${f.errors}/${f.total}=${f.rate}`]));
});
check("评估：31 次确定性检查与边界防误判全部通过", () => {
  assert.equal(evalReport.generatedRobustness.determinismFailures.length, 0);
  assert.ok(evalReport.generatedRobustness.boundary.every((b) => b.ok));
});
check("决策：宽容路线完整率 46/46=100%，严格路线 34/46≈73.9% 且 10 次必改/拦截 3 文档", () => {
  const t = evalReport.strategies["tolerant-log"];
  const s = evalReport.strategies["strict-validate"];
  assert.equal(t.firstPassCompleteness, 1);
  assert.equal(t.recovered, 46);
  assert.equal(s.recovered, 34);
  assert.equal(s.mandatoryAuthorEditActions, 10);
  assert.equal(s.blockedDocuments, 3);
  assert.ok(t.firstPassCompleteness > s.firstPassCompleteness);
  assert.equal(evalReport.chosenStrategy, "tolerant-log");
  assert.equal(evalReport.allGatesPassed, true);
  return { tolerant: t, strict: s, chosen: evalReport.chosenStrategy };
});

// ---- 写出核验 JSON ----
const passed = checks.filter((c) => c.ok).length;
const failed = checks.length - passed;
const report = {
  task: "outline-toc-tolerant-parsing",
  uid: "reczz28iA15GBNVi",
  story: "技术文档目录漏章节：冒号标题被当列表项、H2→H4 跳级整节丢失、引用块内整章不入目录；要求宽容解析+跳过记录、跳级补齐、引用识别、编号以正文为准、确定性、焦点误差≤20%，并对照两条路线按完整率与作者负担选路",
  generatedAt: new Date().toISOString(),
  node: process.version,
  summary: { total: checks.length, passed, failed },
  metrics: {
    strategies: evalReport.strategies,
    focusRates: evalReport.focusRates,
    gates: evalReport.gates,
    chosenStrategy: evalReport.chosenStrategy,
  },
  checks,
};
const outDir = join(ROOT, "artifacts");
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "outline-verification.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
console.log(`\nverify: ${passed}/${checks.length} 通过；写出 artifacts/outline-verification.json`);
if (failed > 0) {
  console.error(`verify: ${failed} 项失败`);
  process.exit(1);
}
