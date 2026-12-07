# paraphrase

改写服务的约束与出厂校验。`node --test` 跑全部自检（根目录 `npm test` 跑整个仓库），
`node paraphrase/verify.mjs` 跑一次端到端冒烟，把审核复盘里的关键数字和规则逐条核对。

## 三条校验（返回之前全部跑完）

审核抽了 500 条改写结果，不合格 87 条（不合格率 87/500 = 0.174），
其中改丢信息 51、改动过大 22、改出事实错误 14。三条校验分别对应这三类问题：

1. 数字/信息保留 —— `numberRetention(original, rewritten)`
   保留率 = 结果中出现的原文数字个数 / 原文数字个数，必须等于 1。
   阿拉伯数字与中文数字都抽（`extractNumbers`），`三点二` 归一化为 3.2，
   所以「三点二倍」写成「数倍」会被判定数字丢失；写成 `3.2 倍` 算保留。
2. 改动过大 —— `similarityGate(original, rewritten, { kind })`
   相似度低于 `REWRITE_SIMILARITY_FLOOR = 0.25` 判 `too_different`，等于下限放行。
   下限按内容性质定：合同类 `contract` 为 0.5（措辞要贴原文，容忍度低），
   营销类 `marketing` 与通用 `general` 为 0.25（允许更大幅度重写）。
   阈值在 `CONTENT_KINDS` 里是策略数据，也可用 `minSimilarity` 单次覆盖。
   `similarity` 是集合 Jaccard：空格分词的拉丁词/数字整词成特征（与旧 `jaccard` 同口径），
   无空格中文按单字建集合。
3. 否定保留 —— `keepNegation(original, rewritten)`
   依赖 `NEGATION_WORDS` 否定词表（最长匹配，含「不/没/没有/无/未/非/勿/莫/别/
   并非/并不/绝不/毫不/尚未/从未/禁止」等），并掩码「非常/未来/别人」这类假朋友。
   原文出现过的否定词在结果里找不到标记就返回 `ok:false, missing:[...]`。
   这条是保守词表核对：句子通顺、相似度够但把否定改没（如「不支持退款」→「支持退款」，
   哪怕句中还残留另一个「无」）照样拦下。

`validateRewrite(original, rewritten, options)` 一次跑齐三条，返回
`{ ok, checks, failures }`；`failures` 不短路，每项带 `check`、`reason` 和
对齐审核台账的 `category`（`lost_information` / `over_edited` / `factual_error`）。

## 重试与兜底

`rewriteWithValidation(rewrite, original, { retries = 2 })`：先改写再校验，
不过就用同一个改写函数重试；默认首次 + 两次重试共 3 次
（`maxAttempts` 可改，`1` 表示不重试）。全部不过则退回原文，
返回 `{ text: 原文, source: 'original', fellBack: true, attempts, history }`；
通过则返回改写结果与尝试记录。兜底的代价是放弃这次改写的价值，所以校验要尽量准。

## 审核抽样与覆盖率（`src/audit.mjs`）

- `defectRate(sampled, invalid)`：87/500 = 0.174。
- `summarizeCategories({ lost_information: 51, over_edited: 22, factual_error: 14 })`：
  分类合计与占比，合计应对得上不合格条数（`auditSnapshot` 的 `ledgerBalanced`）。
- `buildBatch(records, batchSize)`：定时任务按批次大小做确定性等距抽样，
  同样输入重放结果一致；`roundsNeeded(total, batchSize)` 算覆盖全部记录需要多少批，
  批次越小轮次越多、问题发现越慢。
- `validationCoverage(implementedChecks, requiredChecks)`：自动校验覆盖率。
  上线时三条只落地第一条，1/3 ≈ 33%，按十分位取整就是「三成」（`cheng: 3`）；
  三条补齐后为 100%。

## 既有函数

`jaccard`（空格分词集合相似度）、`acceptable`（带上下限的旧判定，默认 min 0.2/max 0.8）、
`keepEntities`（阿拉伯数字实体保留）、`lengthOk`（长度膨胀上限 1.5）保持原行为不变。
