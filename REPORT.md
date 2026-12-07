# 技术文档简化复盘：两个指标都改善，读者为什么更难懂

一次简化后的可读性评估里，平均句长从 42 字降到 24 字，生僻词占比从 11% 降到 7%
（两个数都按题面口径做除法：总字数÷句数、生僻词数÷总词数）。指标变好，读者却说
更难懂。拆开是三个独立问题：切句丢连接词、术语替换丢掉约束性质、结论与细节被拉平。
三件事指向同一条结论：**简化不是变短，是信息重排；重排必须保住逻辑、精度和层次。**

本次在 `simplify/` 模块把三条判据做成确定性函数、回归测试和可复现评估。
全仓 `node --test` 共 **717 个测试全部通过**（基线 687 + 新增
`simplify/test/simplify-feedback.test.mjs` 30 个）；`bash verify.sh` 三段全过，
`simplify/verify.mjs` 的 **32 项故事核验全部通过**。评估证据在
`artifacts/simplify-eval.json` 与 `artifacts/simplify-verification.json`
（这两个文件在 `artifacts/` 下，不进平台的 git 提交，但留在任务工作区）。

## 两条路线在同一语料上的对照

语料是两份按事故形态重建的中文技术文档：`simplify/fixtures/api-doc.md`
（订单写接口，含被反复引用的「幂等」、因果/转折配对长句、括号注释、20 个数字）和
`simplify/fixtures/runbook.md`（发布回滚手册，含 `.mjs` 文件名、版本号）。
术语表与生僻词表在 `simplify/fixtures/corpus.json`，分类有标准答案。

| api-doc.md | 原文 | 修复路线 balanced | 旧指标路线 legacy |
| --- | --- | --- | --- |
| 平均句长（字） | 37.06 | **24.38** | 23.29 |
| 生僻词占比 | 9.36% | 8.55% | 4.27% |
| 句数 / 词数 | 18 / 438 | 29 / 468 | 35 / 585 |
| 连接词保留率 | — | **1.000** | 0.692 |
| 切点位置违规 | — | **0** | 3（配对断口 1 + 依附残句 2） |
| 被保护术语出现次数 | 幂等 7 / 退避 5 / 熔断 5 | **全部不减** | 全部被替换，审计失败 |
| 段落结论覆盖率 | 无角色 | **1.0（10/10 段）** | 0.1（只有全文首句） |
| 关键数字保留 | — | 是 | 是 |
| 重放确定性 | — | 两次深相等（hash `620580d4`） | — |
| 被剥离的句首连接词 | — | 0 | 4 |

| runbook.md | 原文 | 修复路线 | 旧指标路线 |
| --- | --- | --- | --- |
| 平均句长（字） | 41.20 | 32.38 | 26.13 |
| 生僻词占比 | 4.12% | 3.68% | 2.99% |
| 连接词保留率 | — | 1.000 | 0.889 |
| 切点位置违规 | — | 0 | 1 |
| 段落结论覆盖率 | — | 1.0 | 0.143（1/7 段） |
| 重放 hash | — | `9f53d3c2` | — |

旧路线在两个旧指标上的数字反而最极端（api 句长 23.29、生僻词 4.27%），
但第三维度全部翻车。它的定稿文本就是复盘描述的那种东西：标题被换成
`## 同样的请求发多次，结果都一样与重复提交`，`熔断器` 被替成
`故障时自动断开调用器`，术语注释里的逗号被切句器切成句号
（`同样的请求发多次。结果都一样`），`因为/所以/虽然/但是/如果` 被逐句剥离。
修复路线在 api 上把句长压到 24.38，正好落在题面 24 字附近，同时三个新维度满分。
runbook 句长只降到 32.38，是因为配对连接词整组保留、不制造残句，句子允许超长——
这是题面明说的取舍：保住逻辑会拉长句子，两头不能假装同时最优。第三个维度的作用
就是把这个取舍显式量出来、设成写库门槛，而不是只报两个会互相打架的除法指标。

## 事故一：切分位置判据用连接词在句中的位置判断

旧 `splitLong`（原样保留为 `splitLongLegacy`）只按逗号贪心装箱，不看连接词位置。
对题面原句形态 `因为上游服务超时，所以客户端会自动重试三次，最多重试五次。`
（`maxLen:12`），旧实现切出 `因为上游服务超时。` / `所以客户端会自动重试三次。`
/ `最多重试五次。`；旧路线的逐句简化再把独立句首的连接词当冗余删掉，端到端结果是
`上游服务超时。客户端会自动重试三次。`——因果要读者自己补。这条链路被
`legacySimplifyDocument` 确定性重建，测试 `inc1-06` 与核验 `inc1-06` 锁住。

修复把判据做成位置函数，而不是再加一层「切完检查」：

- `findConnectives(text)`（`simplify/src/simplify.mjs`）用 7 类关系词表
  （因果/转折/条件/递进/并列/目的/承接）加接续类，最长匹配，给出每个连接词的
  `start/end`、所属从句 `clauseIndex`、`posInClause`、`atClauseStart` 和
  `pairRole`（前项 opener / 后项 partner，配对表见 `CONNECTIVE_PAIRS`）。
  单字词（`但/却/并/也/还/就/才`）只在从句首认，避免误伤「但是」「和平」。
- `judgeCut(sentence, cutIndex)` 比较候选切点与连接词位置，裁决三种违规：
  `cut-inside-connective`（切点切进词内）、`split-paired-connective`（切点落在
  配对后项之前且左侧有配对前项，即 `因为 A｜所以 B` 断口）、
  `cut-before-dependent`（切点在 `而不是/而是/直到/以及/并/也/还` 这类依附性
  接续成分之前，会产出没有独立主语的残句）。旁边没有连接词、或句首连接词是
  可独立领句的后项（`所以/但是/此外`）时裁决合规，连接词以新句首位置被携带。
- `planSentenceSplits` 在 `policy:"logic"`（新 `splitLong` 默认）下遇到阻断性
  裁决就拒绝下刀，把配对组或依附从句留在同一句，记入 `keptPairs/heldUnits`，
  输出句可以超过 `maxLen`；`policy:"length"` 走旧装箱节奏并保留违规留痕，
  供对照与评估。无连接词的并列句装箱结果与旧实现逐字一致（测试 1 断言）。
- 从句扫描 `clauseSpans` 是括号/代码感知的：`（…）`、`【】`、`「」`、反引号
  跨度内的逗号不是切点，所以 `幂等（同样的请求发多次，结果都一样）` 不会被从
  注释中间切断（测试 `inc1-09`）。句切器 `splitIntoSentences` 对英文句点做了
  后随字符判断，`rollback.mjs`、`3.14`、`v2.0` 不会被误切（测试 `reg-05`）。

夹具上的实测留痕：api-doc 修复路线实际保留了 3 个连接词单元
（`而不是` 依附从句、`虽然…但是` 转折对、`直到` 延续从句），全部实际切点
`cutViolations=0`；两份文档连接词保留率均为 1。故事用例 `causal-pair`、
`turn-pair` 在评估报告里 fixed 配对断口 0、legacy 配对断口 1。

## 事故二：术语按全文出现次数分两类，约束性术语不能换

`幂等` 被换成「重复执行结果一样」字面没错，但它在后文被反复引用、本身是一条
约束条件的名字；换成描述句之后，后文所有「按幂等规则」「复用幂等键」的引用都失去
了锚点。题面给的判据是这个词在全文出现的次数，实现为
`classifyTerms(text, table, { protectAt = 2 })`，计数在**整篇文档**上做（不是单句）：

- `count >= protectAt` → `protect`：被后文引用的约束性术语，不替换；
  `glossProtected` 时只在首次**正文**出现处追加一次通俗注，形态为
  `幂等（同样的请求发多次，结果都一样）`——词本身保留，解释只给一次。
  标题块不加注，共享 `alreadyGlossed` 集合保证全文一次。
- `count === 1` → `replace`：只作解释、没有后文引用，词对词换成业务给的通俗说法。
- `count === 0` → `absent`：不动。

corpus 的分类标准答案在评估里逐项勾稽（`classificationChecks` 全 ok）：
api-doc 中 `幂等` 出现 7 次、`退避` 5 次、`熔断` 5 次均 protect，`背压` 恰好 1 次
replace（定稿里变成 `队列积压时必须启用下游限速。`），`快照` 0 次 absent；
runbook 中 `快照` 1 次 replace（→「备份副本」），`灰度` 2 次 protect。
`auditTermIntegrity` 逐一比对被保护术语改写前后的出现次数，修复路线全部 `after>=before`。

旧行为保留为 `replaceTermsLegacy` 与旧路线，事故复现是完整的：它对表中每个词
`split/join` 全量替换，连 `幂等键` 里的子串、标题里的词、`熔断器` 里的 `熔断`
都换掉，还把带逗号的通俗短语送进切分器制造新断口。评估中旧路线
`protectedTermOk=false`，与复盘的事故现象一一对应。

## 事故三：分级在生成时定，每段第一句是结论

事后把句子标成重点做不到「看出哪句是重点」——重点是生成时的布局决策。
`structureParagraph` 是这个布局的构造器：输入字符串时按句末标点切分，第一句
定为 `conclusion`，其余按原序为 `support`；输入 `{ conclusion, details }` 时
结论块强制位于 `blocks[0]`，API 不提供「细节在前」的构造路径。
`hierarchizeDocument` 按空行解析文档块、识别 Markdown 标题，对每个段落独立
构造结构；`auditHierarchy` 校验每段结论非空且在首块，给出 `conclusionCoverage`；
`toFrontendPayload` 产出前端按接口读回即可渲染的载荷
（`schema:"simplified-doc/v1"`，`paragraphs:[{id, conclusion, supports[]}]`，
另带 headings 与 metrics）。

api-doc 的 10 个段落全部满足结论先行，`auditHierarchy.ok=true`、覆盖率 1；
反馈测试断言前端首段结论就是带一次性注释的完整句
`创建订单接口必须保证幂等（同样的请求发多次，结果都一样）。`，并逐段校验定稿
文本中结论句的位置不晚于第一条支撑。旧 `outline` API 原样保留（仍是全文第一句
当 summary），旧路线的层次维度只有 `1/10=0.1` 的段落覆盖，
`hierarchyConclusionFirst` 门槛失败——这就是「结论和细节拉平」的量化形态。

## 两个指标的算式与第三个维度

指标口径写在 `readabilityMetrics`，与题面算式逐字对应，并用手算用例锁死
（`幂等。幂等。`：6 个非空白字、2 句 → 平均句长 3；分词 2 个、生僻词 2 →
生僻词占比 1）：

```
avgSentenceLen  = countChars(text) / countSentences(text)
rareWordRatio   = rareCount / wordCount
```

字数按 Unicode 码点计非空白字符；词数用确定性 FMM 词典最大匹配 + 未登录 CJK
单字兜底 + 拉丁/数字串成词（`tokenizeWords`），生僻词表由调用方注入
（`corpus.json` 的 `rareWords` 即业务词表示例）。所有比率保留原始除法，
报告里只在展示层四舍五入。

第三个维度没有新造一个模糊分数，而是一组可勾稽的硬量：连接词保留率
（词形多重集）、切点位置违规数（配对断口/依附残句分类计数）、被保护术语完整性、
段落结论覆盖率、关键数字保留（复用 `keepNumbers` 口径）、重放确定性。
`simplifyDocument` 把它们汇总成五个布尔门槛 `gates` 与总 `pass`；
`eval/evaluate()` 再在两份夹具、四个故事用例上汇总成七项总门槛
`allGatesPassed`。反馈测试第 27 个用例直接 `await import("../eval/evaluate.mjs")`
断言 `allGatesPassed===true`，所以 `npm test` 跑的不只是单元断言，也跑整套
指标门槛。

## 服务端链路、版本表与确定性

题面给的架构约束在 `simplify/src/pipeline.mjs` 里立成可测模型：文档在服务端、
前端按接口渲染、简化是写库前一步、改写前后两版都在版本表。
`simplifyDocument` 的顺序是：全文术语分类 → 按块应用术语政策（注释只加一次、
不进标题）→ 段落生成时分级 → 连接词位置感知切分 → 指标与第三维度审计 →
返回定稿文本、层级结构、前端载荷、指标、审计与 `versions`。
`createVersionStore / insertVersion / simplifyAndStore / readDocumentApi`
是版本表的内存模型（行形状对齐 DB 记录：`docId/version/kind/text/parentVersion/
pass/gates/metrics/frontend`）：v1 原文先入库，v2 简化稿带 `parentVersion:1`
与审计结论；`readDocumentApi(store, docId, version?)` 是前端读接口。
`commitSimplifiedVersion(..., { requirePass:true })` 是写库闸门——
`result.pass` 为假时拒绝写 v2 并返回失败的门槛名（反馈测试最后一个用例），
不合格的短而散文本进不了版本表，前端也就读不到。

整条链路是纯函数：没有 `Math.random`、没有 `Date`、没有网络。
`assertDeterministic` 跑两次并比较 JSON 投影与 FNV-1a 哈希；评估里两份文档
重放均一致（hash `620580d4` / `9f53d3c2`），两个独立版本存储对同一文档产出的
v2 逐字相同。题面要求的「同一份文档重放两次给同样的切分结果」由测试 13 与
`arch-02` 锁住。

## 交付物与复现

```
simplify/src/simplify.mjs                 切分/连接词判据/术语政策/分词指标/分级原语（740 行）
simplify/src/pipeline.mjs                 端到端管线、旧路线重建、版本表与写库闸门（414 行）
simplify/test/simplify.test.mjs           既有 10 个测试（未改，全过）
simplify/test/simplify-feedback.test.mjs  新增 30 个反馈回归测试
simplify/fixtures/api-doc.md              事故形态主语料
simplify/fixtures/runbook.md              第二份语料（文件名/版本号/灰度）
simplify/fixtures/corpus.json             术语表、生僻词表、分类标准答案、故事契约、门槛
simplify/eval/evaluate.mjs               双路线评估，写 artifacts/simplify-eval.json
simplify/verify.mjs                       32 项故事核验，写 artifacts/simplify-verification.json
simplify/README.md                        API 与判据说明
verify.sh                                 一键：node --test → 评估 → 故事核验
package.json                              增加 npm run verify / test:simplify
```

复现：`bash verify.sh`（或 `npm test`、`node simplify/eval/evaluate.mjs`、
`node simplify/verify.mjs`）。

## 边界与没有做的事

连接词表是封闭的中文 discourse 词表加规则位置判据，不是统计模型；未收录的连接词
或更复杂的省略句可能漏判，词表与 `DEPENDENT_HEAD_WORDS` 可以按业务语料扩。
分词是确定性最大匹配加单字兜底，生僻词表需要业务方给（`corpus.json` 是样例口径，
不是通用词典）。通俗注释文案来自业务术语表，模块不生成新释义。本交付是确定性的
简化内核与写库前契约；如果线上接模型改写，模型产出的文本应当过同一套
`splitLongDetailed` 与 `gates` 审计，`pass` 之后才允许 `commitSimplifiedVersion`
入库——三个判据因此不依赖某个模型的自觉。
