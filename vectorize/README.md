# vectorize

向量化链路：分词、词频、归一化、相似度，以及入库、索引和版本一致性。
`node --test` 跑自检（52 个用例）；`node vectorize/eval/evaluate.mjs` 跑召回评估。

事故复盘：召回率掉三成，模型和语料都没有换。四个环节里三处要修，另有一处是链路约束。

## 1. 归一化：除以模长，不是除以平方和

模长的平方等于各分量平方之和；归一化除以的是**模长（平方和的平方根）**，
除完模长必须为一。事故实现除的是平方和，除完向量长度不等于一。

数值上，原始向量 `v` 归一化后得到 `v / ‖v‖`；按事故实现得到 `v / ‖v‖²`，
其模长为 `1 / ‖v‖`。原始模长跨两个数量级时，存库后的模长也跨两个数量级（方向相反）。
`norm()` 的定义是 `sqrt(Σx²)`，`normalize()` 用它做除数；`assertUnitNorm()` 在写入前断言模长为一。

修复后召回率恢复：同一份确定性语料上，修复实现前 10 召回 100%，
事故实现（归一化错 + 把点积当余弦）前 10 召回 70%。

## 2. 余弦：必须除以两个模长之积，写入时断言值域

余弦的值域由定义定出，落在 `[-1, 1]`；落在区间外就是算错了。
两个向量的模长都不为一也能算余弦，结果仍在该区间内——但**裸点积**没有上界，
线上为了省一次除法常把点积当余弦用（前提是向量已经单位化）。
归一化一旦出错，这个前提就不成立，点积分数会越界（本仓库语料里最大 3.62，越界 75 次）。

- `cosine()`：`dot / (√Σa² · √Σb²)`
- `assertCosineRange(value)`：越界抛 `COSINE_OUT_OF_RANGE`
- `validateStoredVector(vec, others)`：写入时一次断言模长为一、自相似为一、与已有向量的余弦都在区间内
- `auditVectors(entries)`：存量审计，列出旧库里模长不对、余弦越界的向量

## 3. 分词：按业务同义词组定，不拍脑袋

两种切法都提供：

- `tokensByChar`：汉字逐字、英文按词。同义词共享的字会拉高相似度，
  共享字的无关词也会被一起拉高，不适合做检索。
- `tokensByWord(text, lexicon)`：最大正向匹配。词典由业务维护，
  可以按「词面 → 规范词」把同义词收敛到同一个 token（`汽车`、`轿车` 都归到 `汽车`）。

判据是 `compareTokenizers(data, { lexicon })`：

- `synonymGap`：同一组同义词在两种切法下的相似度差；
- `separation`：同义词相似度 − 无关词相似度，才是能否检索的真正指标。

差得大、且分离度更差的那种切法判定为 `unsuitable`；分离度相同（差在 `eps` 内）时
`winner` 为 `null`，不硬判谁不适合。

## 4. 增量与全量：规则版本对不上就全量重算

`createVectorStore({ modelVersion, rulesVersion, tokenizer })` 模拟数据库向量列：

- `put(id, text)`：编码、断言、连同 `modelVersion` / `rulesVersion` 一起写入；
- `recomputeNeeded()`：返回与当前版本不一致的 `stale` id，**判据是规则版本号与向量表里记的版本号不等**（模型版本同理）；
- `recomputeAll()`：全量重算，并立即作废旧索引；
- `setRules(version, { tokenizer })` / `setModel(version)`：升级版本、换分词器；
- 规则变更后只增量追加新文档是错的：新向量与旧向量不可比，必须全量重算。

## 5. 索引与版本一致性

索引由定时任务每天构建一次：

- `buildIndex()`：还有旧版本向量时拒绝构建（`stale_vectors`）；
- `indexDue(at)`：没有索引、版本变化、或距上次构建满一天时判定需要重建；
- `indexInfo.pending`：索引之后新写入、尚未进索引的文档数量。

检索要求编码端、索引端、查询端三者版本一致：

- 索引与当前编码器不一致 → `version_mismatch`；
- 前端搜索框带来的 `client` 版本与索引不一致 → `client_version_mismatch`；
- 任一版本对不上，返回 `{ ok: false }`，**不返回结果**。

模型版本和规则版本必须一起记；`versionsMatch()` 要求两者都相等。

## 6. 确定性

`sameVector(a, b)` 比较两份向量是否逐键相等；`assertDeterministic(tokenizer, samples)`
对同一段文本编码两次，结果不同即抛 `NON_DETERMINISTIC`——说明分词里有随机成分。
