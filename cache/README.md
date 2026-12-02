# cache

语义缓存模块。除原有的 `cosine / createSemanticCache / savedCost` 基础能力外，
本目录交付了一套可复算的「等价标定 → 可缓存性分类 → 多轮上下文入键 → 粒度对照 → 双次重放」
完整方案，对应线上「成本降四成但答案驴唇不对马嘴」的整改。

## 复现实验

```bash
node cache/bench/cache-calibrate.mjs      # 跑全部标定/回放，写 artifacts/cache-evaluation.json 并打印结论表
node --test cache/test/semantic-cache.test.mjs   # 16 条加固自检
npm test                                   # 全仓自检（基线 299 + 本模块 16 = 315 全过）
```

实验只依赖仓库内 `cache/data/cache-cases.mjs`（19 等价组 / 14 陷阱对 / 7 会话 / 62 回放事件 /
237 标定对）与 `cache/src`，不访问网络、不读 `artifacts/`；bench 会自行创建 `artifacts/`。
所有判定为纯函数，无随机数/时钟参与，同一批问句重放两次判定逐字段一致
（bench 与测试均校验 `hash1 === hash2`）。

## 三个结论（实测值，随脚本可复算）

1. **相似度阈值由「误命中可接受率」反解，不拍脑袋。**
   在 237 个标注对上，误命中率 FPR(τ) 随 τ 单调下降；`calibrateThreshold` 取满足
   `FPR(τ) ≤ α` 的最低可行阈值（即 TPR 最高的边界）。本确定性中文词典向量器
   （`zh-lex-1`，特征=中文单字/二元组+拉丁数字词+同义词概念+规范实体，L2 余弦）上：

   | 泳道（错答代价） | 容忍度 α | 反解 τ | 实测 FPR | 实测 TPR |
   |---|---|---|---|---|
   | 纯知识（cost≈0.1） | 0.0451 | **0.4026** | 0.0378 | 1.000 |
   | 服务（cost≈0.5） | 0.0255 | **0.7209** | 0 | 0.923 |
   | 交易（cost≈0.95） | 0.00345 | **0.7209**（α=0.001 同边界） | 0 | 0.923 |

   生产默认取严格边界 **τ\*=0.7209**（该向量器分数尺度；最难负例为同实体不同意图
   「iPhone 15 多少钱 ≠ iPhone 15 现在有货吗」，score=0.720894，阈值恰在其上方）。
   注意绝对数值依赖向量器尺度：换成神经 embedding 后同一反解流程通常落在 0.90–0.95
   余弦带，**方法（FPR 反解 + 单调扫描）不变**。对照：旧的偏低固定阈值 0.55 在 62 事件
   回放中产生 7 个错答；τ=0.7209 时 5 个、τ=0.8 时 3 个——阈值-错答 tradeoff 可复现。

2. **按「答案是否依赖实时数据」分类，只有纯知识类进全局语义缓存。**
   `classifyAnswer` 与数据集 19 个组标签 100% 一致：
   - `pure_knowledge`（退货政策/流程、运费、保修、重置密码、发票、发货时效、优惠券用法）
     → `cacheDecision` 给 `semantic`，全局命名空间 + 标定阈值；
   - `realtime`（价格/库存/金价，8 组）→ 默认 `live` 直接取实时数据，**不进语义缓存**；
     若要快照，只能用 `createVariableKeyCache`：键含依赖变量取值
     （`rt:stock:@p:iphone15#vars(stock=12)`）+ TTL + `invalidate`，数据变即换键/失效；
   - `user_scoped`（订单/账户）→ `userId` 硬命名空间 + 实时/变量键，绝不进全局语义缓存。
   反例复现：旧的「只按问题文本、无用户维度」缓存里，Alice/Bob 两句完全相同的
   「我的订单到哪了」并列入库、先入为主，Bob 的事件 `ev-040` 命中 Alice 的订单答案
   （数据泄漏）；推荐管线对同一事件按 `u-bob` 命名空间正确返回 `ans.order.bob.generic`。

3. **多轮缓存键包含「最近 3 轮上下文摘要 + 指代消解实体」，不是只有当前问句。**
   `resolveContext(history, current, {lastTurns:3})` 产出规范摘要
   `turns=[最近三轮原文] current=... refs=[它->@p:iphone15]` 及其 FNV 指纹 `ctxFp`
   （进结构化键的 `c:<ctxFp>` 段）；增广向量文本以当前句意图为主，补上消解出的实体标签
   （当前句抽不出意图时才补紧邻上一轮话题）。实测 9 个跟进轮：
   裸当前句匹配正确 2/9（h1=0.222），上下文入键后正确 7/9（h_ctx=0.778）且 **0 错答**；
   三句完全相同的「那它有货吗」在 Alice(iPhone15)/Bob(MBA)/Grace(MBP) 三个会话中
   得到三个不同 `ctxFp` 并分别命中 `ans.stock.iphone15 / .mba / .mbp`。
   题面近似式 `多轮命中率 ≈ 单轮命中率 × 上下文可复用比例` 在本数据上
   h1=0.222、R=1.0、预测 0.222，与裸当前句实测一致；上下文入键通过携带上文锚点超过该朴素上限。

## 两种缓存粒度对照（各算一次，按命中率与实现复杂度排序）

同一批 35 条 held-out 口语改写（`cache/data/cache-cases.mjs: GRANULARITY_QUERIES`），
均以 19 个组的规范问法播种：

| 粒度 | 正确命中率 | 误命中率 | 抽取覆盖 | 模式专属代码 | 流水线阶段 | 复杂度分 |
|---|---|---|---|---|---|---|
| 整句缓存 `sentence-cache.mjs`（+`vectorize.mjs`） | 0.8571（实体子集 0.9167/知识 0.8261） | 0 | 1.000 | 69 行 | 4 | 4.125 |
| 实体+意图 `entity-intent-cache.mjs`（+`slots.mjs`） | **0.9714**（实体子集 0.9167/知识 **1.0**） | **0（键结构保证）** | 0.9714 | 141 行 | 7 | 10.975 |

排序：命中率轴 entity+intent 胜；复杂度轴整句胜。成本加权效用（λ=0.1）
U(整句)=0.8195 vs U(实体意图)=0.8714，交叉 λ*=0.1831。按题面「按错答代价定」的原则，
**选定实体+意图为交易/多轮/用户隔离主泳道的主键粒度**（跨实体/跨意图/跨用户/跨上下文
碰撞在键层不可能），整句语义缓存作为词典外长尾纯知识的兜底——即交付管线里
知识泳道走 `SentenceCache`+标定阈值，交易/多轮走槽位+上下文+变量键的混合架构。

## 文件地图

- `src/cache.mjs`：原基础 API（保持兼容）+ 统一 re-export 新模块。
- `src/vectorize.mjs`：确定性中文向量化（特征、稀疏余弦、FNV、哈希稠密向量）。
- `src/slots.mjs`：实体/意图规则抽取与槽位覆盖判定。
- `src/context.mjs`：最近 N 轮摘要、指代消解、`ctxFp`、上下文增广文本。
- `src/policy.mjs`：答案依赖分类、缓存决策、确定性结构化键、变量键 TTL 缓存。
- `src/calibrate.mjs`：FPR/TPR、单调性校验、容忍度反解阈值、代价→容忍度。
- `src/sentence-cache.mjs`：粒度 A（整句语义缓存，含用户命名空间与上下文增广）。
- `src/entity-intent-cache.mjs`：粒度 B（实体+意图规范键精确缓存）。
- `src/evaluation.mjs`：标定对构造、粒度对照、naive/hardened 回放策略、多轮消融、总装 `runAllExperiments`。
- `data/cache-cases.mjs`：全部标注数据与固定回放批次（无随机）。
- `bench/cache-calibrate.mjs`：可复现实验入口，写 `artifacts/cache-evaluation.json`。
- `test/cache.test.mjs`：原 14 条自检（未改动语义）；`test/semantic-cache.test.mjs`：新增 16 条。
