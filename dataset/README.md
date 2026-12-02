# dataset

`node --test` 跑自检。

## 划分、归一化、去重

- `split(items, { ratio, seed })`：确定性 LCG 排序划分，同 seed 同切分。
- `normalize(text)`：小写并去掉空白与 Unicode 标点（中文标点同样处理），是所有比较的基础。
- `dedupe(items, keyOf)`：归一化键去重，返回 `{ kept, dropped }`。
- `stratify(items, keyOf)`：按层计数排序，层样本太少说明覆盖不足。

## 泄漏检测（两阶段）

- `exactLeaks(train, test, keyOf)`：归一化精确键命中，抓逐字泄漏。
- `charNgrams(text, n)` / `jaccard(a,b)` / `dice(a,b)`：字符 n-gram 集合与相似度系数。
- `textSimilarity(a,b)`：默认**字符二元组 Dice**，短中文问句的近重复检测；同模板换实体约 0.71，加两个字的近重复 ≥0.83，阈值 0.8 可分开。`ngramJaccard(a,b,n=3)` 是更严格的复核信号，`editSimilarity(a,b)` 给编辑距离比。
- `findNearLeaks(train, test, { threshold=0.8, ngram=2, metric='dice' })`：全量配对扫描，返回达标配对。
- `leakageDetection(train, test, { threshold=0.8 })`：一个函数给结论——`exact`（精确命中）、`near`（归一化键不同但相似度达标，每条 test 取最强匹配）、`flagged`、`flaggedCount`、`leakRate`、`flaggedTestIds` 和剔除后的 `clean`（保持原顺序）。

## 多轮评测构造

- `createRng(seed)`：mulberry32 确定性随机，给 `next/int/pick/shuffle`，采样与洗牌可复现。
- `detectContextDependence(text)`：代词/指示词（他/她/它/这个/那个/对方…）与承接式省略（“那它呢？”“多少呢？”）判上下文依赖；完整短句“请问深圳的面积是多少？”不误判。
- `buildMultiTurnItems(sessions, { seed, limit, maxContextTurns, includeSelfContained })`：把 `{ id, turns:[{role, content, gold?, coref?}] }` 会话日志构造成多轮评测项 `{ id, sessionId, turnIndex, question, answer, coref, cues, context }`；`coref` 显式标注优先，gold 缺省取其后第一条 assistant 回复；输出按 id 排序，`limit` 抽样同 seed 稳定。
- `stripContext(item)`：剥掉上文的对照视图（模拟旧单轮脚本喂法）；`toSingleTurn(item)`：转 `{ q, a }` 旧格式。

端到端的泄漏/多轮复盘与数字在 `../evalgap/`。
