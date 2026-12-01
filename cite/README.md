# cite

引用溯源模块：片段定位、引用编号、未引用检出，以及**生成完成后的引用重编号**（修复「正文 `[3]` 与底部第 3 条不是同一来源」的错位）。零依赖 ESM，Node 18 兼容。

- 自检：`node --test`（全仓 242 个用例，其中本目录 `cite/test/cite.test.mjs` 10 个、`cite/test/renumber.test.mjs` 21 个）
- 可复现评测：`node cite/bench/renumber-bench.mjs`（或 `npm run bench:cite`），结果写入 `cite/bench/renumber-results.json`

## 题面三个结论（均为 `cite/src/renumber.mjs` 导出的默认策略，且在执行路径中实际生效）

| # | 结论 | 取值 | 依据 / 口径 |
|---|---|---|---|
| 1 | **编号分配的时机** | `NUMBERING_TIMING = 'post_generation'`：生成完成后、按成稿里实际出现的标记一次性重新编号；检索时的 `oldIndex` 只是临时句柄 | 错位比例 **δ = 1 − M/N**（`mismatchRatio`）：检索分配 N 个编号、成稿实际引用 M 个不同片段，δ 即被丢弃编号占掉的位。开场场景 N=5、M=3 → δ=0.4；`M≪N` 时如 N=20、M=2 → δ=0.9、N=50、M=1 → δ=0.98，几乎全错。流水线默认总是重编号（`renumberDecision({force:true})`）；δ 同时是批量门禁：`threshold` 默认 0（任何 M<N 都触发），也可按成本上调（如 0.2 时 N=10,M=9 的 δ=0.1 不触发） |
| 2 | **编号与顺序的对应** | `order: 'occurrence'`（默认，按标记在正文首次出现的位置编号）或 `order: 'source'`（按来源规范顺序编号，可用 `sourceOrder` 指定）；**二选一，选定后不与相关度重排混用** | 产品阅读方式决定：从上往下读的问答形态用 `occurrence`，正文首次出现编号严格 1..K 递增、自然连续，代价是来源列表按出现顺序排列；用户习惯先看底部来源列表的形态用 `source`，列表按来源码元序整齐排列，代价是正文编号可不连续（实测同一输入 occurrence 正文序列 `[1,2,3]`/列表 `z1,a1,m1`；source 正文序列 `[3,1,2]`/列表 `a1,m1,z1`）。无论哪种模式，**来源列表数组顺序就是新编号 1..K 的顺序**，`assertCitationConsistency` 逐号校验，分数 `score` 只随条目携带、绝不参与编号排序 |
| 3 | **重复来源的处理** | 三种策略对照后选定 **`duplicates: 'mergeAnnotated'`**（同源合并为一个编号，列表标注「引用 n 次」） | 三策略各算「来源列表重复率」`listDuplicationRate = (行数 − 不同来源数)/行数` 与「正文可读性评分」`bodyReadability`（0.45×首次出现单调性 + 0.35×编号-来源一一对应 + 0.20×相邻标记平滑度，权重与公式见源码），按 **重复率升序 → 可读性降序 → 引用次数标注优先** 排名。评测语料（6 个场景、其中 2 个含同源重复）聚合结果：`merge` 与 `mergeAnnotated` 平均重复率 **0.000**、可读性 **0.9429**；`perEntry`（每个被引片段一个编号）平均重复率 **0.4107**、可读性 **0.8277**。重场景中 perEntry 重复率高达 0.571（7 行里 4 行是重复来源）。`merge` 与 `mergeAnnotated` 在题面要求的两项指标上完全持平（正文映射相同），破平的第三属性正是题面给出的区别：标注引用次数保留了「同一来源被引多次」的信号，避免读者误以为只有一条来源 |

**确定性契约**：`renumberCitations` 是纯函数（无随机、无时间、排序全部带显式比较键与下标/键破平）。同一份回答渲染两次，`{ answer, citations, mapping, stats }` 深相等；检索表数组逆序/打乱而 `oldIndex` 显式时，映射与列表逐字段不变。`cite/test/renumber.test.mjs` 第 14、15 条与 bench 的 `invariants` 锁定该契约。

## 错位是怎么发生的、修复如何生效

题面开场场景（`cite/bench/renumber-bench.mjs` 的 `canonical-drift`）：

- 检索编号 1..5：`[1]=c1(a.example)`、`[2]=c2(b.example，生成时丢弃)`、`[3]=c3(c.example，关键证据)`、`[4]=c4(d.example，丢弃)`、`[5]=c5(e.example)`。
- 成稿沿用旧号：`结论见[1]。关键证据是[3]，另有补充[5]。`（M=3，δ=0.4，旧号 2/4 占位）。
- 错误修法：只用被引用 id 调既有 `buildCitations(table, ['c1','c3','c5'])`，列表按位置编成 1=c1、2=c3、**3=c5**；正文 `[3]` 经 `linkify` 跳到 `https://e.example/5`（应为 `https://c.example/3`），且旧 `[5]` 在 3 条列表里越界。`validateMarkers` 只查越界，查不出这种语义错配。
- 正确修法（本模块一次调用）：

```js
import { renumberCitations, renderSourceList, linkify } from './src/cite.mjs';

const fixed = renumberCitations(answer, retrieved, {
  order: 'occurrence',            // 从上往下读
  duplicates: 'mergeAnnotated',   // 同源合并 + 标注次数
});
// fixed.answer    => '结论见[1]。关键证据是[2]，另有补充[3]。'
// fixed.mapping   => { 1: 1, 3: 2, 5: 3 }
// fixed.citations  => [
//   { index: 1, id: 'c1', source: 'https://a.example/1', citeCount: 1, ... },
//   { index: 2, id: 'c3', source: 'https://c.example/3', citeCount: 1, ... },
//   { index: 3, id: 'c5', source: 'https://e.example/5', citeCount: 1, ... },
// ]
const listMarkdown = renderSourceList(fixed.citations, { annotateCount: true });
const linkedAnswer = linkify(fixed.answer, fixed.citations); // 复用既有链接化
```

bench 实测的旧流水线错位实证：`正文旧[3] 预期 c3，朴素列表第3条=c5(https://e.example/5)`；重编号后 `旧3→新2，新第2条=c3(https://c.example/3)`。

## API

| 导出 | 作用 |
|---|---|
| `retrievalTable(chunks)` | 把检索结果归一为带临时 `oldIndex`（缺省按数组位置 1..N）、`snippet` 的表；兼容既有 `{ id, source, text }` |
| `mismatchRatio(N, M)` | 错位比例 δ = 1 − M/N（N=0 记 0，M 夹到 [0,N]） |
| `renumberDecision({ N, M, threshold, force })` | 由 δ 给出 `{ timing, ratio, ratioHit, renumber }` |
| `auditAlignment(answer, retrieved)` | 只审计不改写：`N/M/δ/staleOldNumbers/invalidMarkers/drift/shouldRenumber` |
| `renumberCitations(answer, retrieved, opts)`（别名 `renumberAnswer`） | 核心：返回 `{ answer, citations, mapping, stats }`；`opts.order`、`opts.duplicates`、`opts.sourceOrder` |
| `assertCitationConsistency(answer, citations)` | 校验新号连续、每个标记有对应条目、每条目被引用；`{ ok, errors }` |
| `listDuplicationRate(citations)` / `countUniqueSources(citations)` | 来源列表重复率 / 不同来源数（无 source 的片段按 id 各自成组） |
| `bodyReadability(answer, citations)` | 透明加权的正文可读性评分 0..1 |
| `renderSourceList(citations, { annotateCount })` | 渲染 Markdown 有序来源列表，可选「（引用 n 次）」标注 |
| `compareDuplicatePolicies(answer, retrieved, opts)` | 三策略各算两项指标并排名，返回 `{ rows, ranking, selected }`（行内不含内部结果对象，可 JSON 序列化） |
| `rankDuplicatePolicies(rows)` / `policyOverallScore(row, weights)` | 稳定排序规则 / 加权综合分（敏感度分析） |
| `resolveCitationAnswer(answer, retrieved, opts)` | 一站式：审计 + 策略对照 + 默认策略重编号 + 带标注列表 Markdown |
| 常量 | `NUMBERING_TIMING`、`ORDER_OCCURRENCE/SOURCE`、`DUPLICATE_MERGE/PER_ENTRY/MERGE_ANNOTATED`、`DEFAULT_ORDER`、`DEFAULT_DUPLICATE_POLICY`、`DEFAULT_RENUMBER_RATIO_THRESHOLD` 及中文 label |

原有 `buildCitations` / `extractMarkers` / `validateMarkers` / `linkify` 行为与签名不变；新模块经 `cite/src/cite.mjs` 的 `export *` 统一导出。未知旧标记（检索表中不存在的编号）与既有 `linkify` 约定一致：原样保留并进入 `stats.invalidMarkers`，由 `auditAlignment` / `assertCitationConsistency` 报出，不会被静默吞掉。

## 评测产物

`cite/bench/renumber-results.json` 由 `cite/bench/renumber-bench.mjs` 每次运行重新生成，包含：

- `mismatchSweep`：N∈{5,10,20,50} 与多档 M 的 δ 表（如 N=5,M=3→0.400；N=20,M=2→0.900；N=50,M=1→0.980）；
- `scenarios`：6 个场景（开场错位、重同源、轻同源、顺序分歧、非法标记、M≪N）的审计、三策略指标、排名与旧流水线错位实证；
- `aggregatePolicyMetrics` / `aggregateRanking`：重复场景 macro 平均，选定 `mergeAnnotated`；
- `invariants`：重跑一致、换表序一致、一致性校验全部通过。

评测脚本同时被 `cite/test/renumber.test.mjs` 最后一条用例以子进程方式复跑并校验产物契约，保证文档里的数字与代码行为不脱节。
