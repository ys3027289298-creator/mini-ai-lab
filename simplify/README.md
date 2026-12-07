# simplify

技术文档简化的确定性内核。复盘结论：**简化不是变短，是信息重排**——重排要保住逻辑、
精度和层次。只盯平均句长、生僻词占比两个除法指标，会得到「短而散」的文本。

```bash
node --test                       # 全仓自检（含 test/simplify-feedback.test.mjs）
bash verify.sh                    # 全量测试 + 双路线评估 + 32 项故事核验
node simplify/eval/evaluate.mjs  # 只跑评估，写 artifacts/simplify-eval.json
node simplify/verify.mjs          # 只跑故事核验，写 artifacts/simplify-verification.json
```

## 三个判据（对应三起客诉事故）

1. **切分保住连接词（逻辑）**。长句在逗号/分号处按从句装箱，但切点受连接词位置
   裁决：`因为 A，所以 B` 这种成对关系不在配对连接词之间下刀，宁可句子超长；
   `而不是/直到/并` 这类依附从句不切成残句；无配对前项的句首连接词（`请求超时，
   所以重试`）允许断句，但连接词原样成为新句首（marker carry）。括号注释、反引号
   代码跨度内的标点不是切点。
   - `findConnectives(text)`：连接词词表（7 类关系 + 接续类）与位置
     `{word, relation, start, end, clauseIndex, posInClause, atClauseStart, pairRole}`。
   - `judgeCut(sentence, cutIndex)`：位置判据裁决，违规类型
     `split-paired-connective` / `cut-before-dependent` / `cut-inside-connective`。
   - `splitLong(text, { maxLen=40, policy="logic"|"length" })`：主切分 API（签名与
     旧版兼容；无连接词时装箱结果与旧贪心一致）。
   - `splitLongDetailed(...)`：返回 `{ sentences, cuts, connectives, keptPairs }` 留痕。
   - `splitLongLegacy(text, { maxLen })`：旧贪心实现原样保留，用于复现事故与对照。
2. **术语按全文出现次数分两类（精度）**。`classifyTerms(text, table, { protectAt=2 })`
   给出每个术语的 `count/action`：`count>=2` 是在后文被引用的约束性术语（如
   「幂等」出现 7 次），`protect` 不替换，只在首次正文出现处加一次通俗注
   （`幂等（同样的请求发多次，结果都一样）`）；`count==1` 只作解释，`replace`
   换成通俗说法；`count==0` 缺席不动。
   - `replaceTerms(text, table, { reuseAware=true, glossProtected=false, context })`
     保持旧 `{ text, used }` 返回形状。
   - `applyTermPlan(source, plan, { glossProtected, alreadyGlossed })`：按块应用、
     注释全文只加一次。
   - `replaceTermsLegacy`：旧的无差别全量替换（事故二复现）。
   - `auditTermIntegrity(original, simplified, plan)`：被保护术语出现次数不得减少。
3. **分级在生成时定（层次）**。每段第一句是结论，后面是支撑，角色在布局构造时
   定死，不做事后调整。
   - `structureParagraph(string | { conclusion, details })` →
     `{ conclusion:{role:"conclusion"}, supports:[{role:"support"}], blocks }`。
   - `hierarchizeDocument(text)`：空行分段、识别 Markdown 标题，逐段结构化。
   - `auditHierarchy(hierarchy)`：结论必须非空且位于每段 `blocks[0]`。
   - `toFrontendPayload(docId, hierarchy, metrics)`：前端按接口读回渲染的载荷
     （`schema: "simplified-doc/v1"`，段落 `{ id, conclusion, supports }`）。
   - `outline(text)`：旧的全文首句摘要 API 保持不变，仅作旧路线对照。

## 指标（两个除法 + 第三个维度）

- `countChars(text)`：非空白码点数；`countSentences(text)`：智能句切（不误伤
  `rollback.mjs`、`3.14`）。
- `readabilityMetrics(text, { rareWords, lexicon })`：
  `avgSentenceLen = charCount / sentenceCount`、
  `rareWordRatio = rareCount / wordCount`；词法用确定性 FMM 最大匹配 + 单字兜底
  + 拉丁数字串成词（`tokenizeWords`、`rareWordStats`），无外部依赖。
- 第三维度审计在管线结果 `logic` 里：`connectiveRetention`（连接词词形多重集保留率）、
  `pairedBreaks` / `dependentCuts` / `cutViolations`（切点位置违规）、
  `termIntegrity`、`hierarchy`（结论覆盖率）、`numbers`（关键数字不丢，
  `keepNumbers` 旧 API 保留）。

## 服务端链路与版本表

`simplifyDocument(text, options)` 是写库前的确定性一步：全文术语分类 → 块级术语
政策 → 段落生成时分级 → 连接词位置感知切分 → 指标与逻辑审计 →
`{ simplifiedText, hierarchy, frontend, metrics, logic, gates, pass, versions }`。
全部纯函数、无随机、无时钟，重放两次 JSON 深相等。

`legacySimplifyDocument(text, options)` 重建旧路线（贪心切分 + 全量术语替换 +
逐句剥离句首连接词 + 全文单结论），在同一语料上复现三起事故，供双路线对照。

`createVersionStore()` / `insertVersion()` / `simplifyAndStore()` /
`readDocumentApi()` 是版本表的内存模型：原文 v1 与简化稿 v2 都留表，v2 带
`parentVersion`、审计 `gates` 与指标，前端读最新版本或指定版本。

## 语料与评估

- `fixtures/api-doc.md`：订单写接口文档（幂等 7 次、退避 5 次、熔断 5 次、
  背压 1 次；含因果/转折配对长句、括号注释、数字）。
- `fixtures/runbook.md`：发布回滚手册（快照 1 次可换、灰度 2 次受保护；含
  `.mjs` 文件名与版本号）。
- `fixtures/corpus.json`：业务术语表、生僻词表、分类标准答案、故事用例与门槛。
- `eval/evaluate.mjs`：两路线 × 两文档对照 + 故事契约 + 分类勾稽 + 确定性，
  结果写 `artifacts/simplify-eval.json`；被反馈测试以 `evaluate()` 复用。
- `verify.mjs`：32 项故事级核验，写 `artifacts/simplify-verification.json`。

最新一次评估的关键数字见仓库根 `REPORT.md`。
