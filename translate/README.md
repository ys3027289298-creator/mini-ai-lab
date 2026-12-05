# translate

翻译：语言识别、占位符与数字保护、术语一致、长度预算。零依赖 ESM，Node 18 兼容。

- 自检：`node --test`（全仓 524 个用例，其中本目录 40 个）
- 可复现评测：`node translate/bench/protect-bench.mjs`（或 `npm run bench:translate`），结果写入 `artifacts/translate-protect.json`

## 线上问题与根因

翻译功能上线后，界面上的数字被翻错了——例如价格从「一千二百」变成「一千五百」。

根因有三层，都在「送进去之前」与「拿回来之后」的处理上：

1. **输入没区分数据与文案**：整段界面文案连同示例数据（价格、数量、变量）一起送进模型。模型把数字也当成需要翻译的内容；数字在不同语言里的写法不同，于是它按目标语言的习惯改写了。读起来是通顺的，所以**没人发现**——这是最危险的地方。
2. **标记没被要求保留**：即使做了占位符保护，模型仍可能把标记当成噪声删掉。
3. **还原按位置匹配**：不同语言语序不同，同一句里两个占位符的相对顺序可能被调换；按出现顺序匹配会把两个值串位。

## 三个结论（均为 `translate/src/translate.mjs` 的默认行为）

| # | 结论 | 取值 | 依据 / 口径 |
|---|---|---|---|
| 1 | **标记的形态** | `MARKER_FORM = 'private-use-numbered'`：一对 Unicode 私有区字符包裹编号，即 `\uE000<id>\uE001`；变量与数字**同时**保护 | 私有区码位（U+E000–U+F8FF）在普通文案里几乎不出现，模型不会把它当成应翻译的正文，也不会改写成别的字符；带编号才能支撑结论三的按编号还原。数字单独保护是硬需求：不保护直接翻时，bench 的 7 条语料 **7 条全被改写**、平均数字改写率 **90.5%**；保护后模型看不到标记内部，改写率 **0** |
| 2 | **还原的校验** | 还原前做三重校验：标记总数、逐编号是否齐全/是否重复、开闭字符是否成对。任一不符 → **退回重译**（默认最多 3 次，即首次 + 两次重译）；全部失败时返回 `null`，**绝不交出缺标记的半成品** | bench 的固定调用计划里 7 条有 4 条的首次调用被模拟模型删掉一个标记，全部被 `count_mismatch` 拦下、第 2 次补齐，**最终成功率 100%**，22 个标记共 11 次调用（无漏标记的 3 条一次通过）。校验比只比数量更细：编号写错但数量对时能区分 `missing`/`unexpected`，重复标记能报 `duplicated` |
| 3 | **语序的处理** | 编号由**原文里变量的出现顺序**分配（`slots[i]` = 第 i 个原样片段），还原时**按编号取**，不按译文里的出现位置取 | bench 的 swap 用例：原文 `价格 1200，库存 35` → 编号 0=1200、1=35；译文调换成 `Stock {1}, price {0}` → 按编号还原得 `Stock 35, price 1200`（正确）；若按出现位置还原会串成 `Stock 1200, price 35`（错误）。该对照写入 bench 报告 |

三个结论的数值都由同一套源码常量与校验规则直接产出，bench 以固定语料复跑验证，误差不存在外部标定漂移。

## 两阶段翻译（翻完再按语义回填）

模型被要求保留标记时注意力被分散，译文会生硬。可以改成两阶段：先翻（不带标记约束），再按语义回填变量。

- **回填成功率** = 成功回填的标记数 / 总标记数（`backfillSuccessRate` / `assessBackfill`）。
- **阈值由回填错误的代价定出**：设额外一次调用代价为 `extraCallCost`、回填错一个标记的代价为 `backfillErrorCost`，则要求
  `(1 - p) · backfillErrorCost ≤ extraCallCost`，即 `p ≥ 1 - extraCallCost / backfillErrorCost`（`backfillThreshold`）。
  默认 `extraCallCost = 1`、`backfillErrorCost = 10` → 阈值 **0.9**（`DEFAULT_BACKFILL_THRESHOLD`）。
- 低于阈值 `shouldUseTwoStage` 返回 `useTwoStage: false`，**退回单阶段**。
- 取舍：标记约束严格则不出错但译文质量降；两阶段质量好但多一次调用、且回填失败会错译。

## 两种做法对照

| 做法 | 调用成本 | 译文质量 | 代价 |
|---|---|---|---|
| 标记保护（`markerProtection`） | 1 次 | 受标记约束影响，略生硬 | 一次调用完成，但影响流畅度 |
| 变量抽出 + 分句翻（`extractVariables`） | 2 次（抽取/分句 + 翻译） | 好 | 要处理断句、变量归属 |

`compareTranslationStrategies(rows, { prefer })` 各算一次调用成本与质量，按这两项排序选一个：
默认按质量降序（选出变量抽出），`prefer: 'cost'` 时按成本升序（选出标记保护），完全并列时按名字稳定破平。

## API

| 导出 | 作用 |
|---|---|
| `detectLang(text)` | 中/英/未知识别 |
| `protect(text, { protectNumbers })` | 把变量与数字按出现顺序替换成带编号的私有区标记，返回 `{ text, slots }` |
| `restore(text, slots)` | 按编号还原；未知编号原样保留 |
| `inspectMarkers(text, slots)` | 还原前校验：`count/openCount/closeCount/ids/missing/duplicated/unexpected/reason` |
| `restoreChecked(text, slots)` | 校验 + 还原一体，失败也返回文本与失败明细 |
| `translateWithMarkers(src, translateFn, opts)` | 保护 → 翻译 → 校验 → 失败重译 → 按编号还原；`translateFn(text, { prompt, attempt, total })` 返回字符串或 `{ text }` |
| `buildTranslationPrompt(text, { target, total })` | 生成明确要求保留标记的提示 |
| `backfillSuccessRate(n, total)` / `assessBackfill(text, slots)` | 回填成功率（成功回填的标记数 / 总标记数） |
| `backfillThreshold({ extraCallCost, backfillErrorCost })` / `shouldUseTwoStage(rate)` | 阈值与「是否退回单阶段」 |
| `compareTranslationStrategies(rows, { prefer })` | 两种做法按成本/质量排序 |
| 既有 | `glossaryCheck`（术语一致）、`lengthRatio`（长度预算），签名不变 |

数字保护的范围：阿拉伯数字（含千分位、小数点）、货币符号（`¥$€£`）、百分号/千分号、常见单位符号（`°C`、`km/h`、`kg`、`ms`…），以及两位以上的中文数字（`十一`、`百分之九十`、`一千二百`）。单字「一/两」和「统一」「一些」这类口语片段不保护，避免误伤普通词。`protectNumbers: false` 可只保护变量。

## 确定性

`protect` / `restore` / `inspectMarkers` / `backfill*` / `compareTranslationStrategies` 都是纯函数，无随机、无时间；`translateWithMarkers` 的结果只由 `translateFn` 的返回决定。bench 对同一语料调用两次，结果 JSON 逐字节相同。`node --test` 的「同一段文案重放两次得到同样的还原结果」用例锁定该契约。

## 评测产物

`artifacts/translate-protect.json` 每次运行重新生成，含：

- `summary`：`naiveNumberRewriteRate`（不保护时的数字改写率）、`markerFinalSuccess`、`markerFirstAttemptLoss`（首次被校验拦下的条数）、`markerTotalAttempts`；
- `conclusions`：三个结论的机器可读取值；
- `cases`：每条语料的原文、槽位、naive 输出与改写率、标记保护结果（成功/尝试次数/失败原因）、变量抽出对照的成本与质量；
- `checks`：全部硬验收（确定性、校验、语序、阈值、策略排序）。
