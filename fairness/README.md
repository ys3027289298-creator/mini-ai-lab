# fairness

招聘筛选模型的公平性流水线。`node --test` 跑自检（26 个用例）。

只删显式性别字段不等于中立——社团、兴趣、工作间断期这类**代理变量**照样把偏差带进来。
模块按偏差的四个来源分层处理：

1. **代理检测** `detectProxies(rows, features, sensitive, { threshold })`
   - 数值特征走皮尔逊相关，类别特征走 Cramér's V；相关性绝对值超过业务阈值即标记
   - 阈值由业务能接受的最大相关性定出，不由模型自定
2. **代理处置与审计** `reviewProxies(report, necessary, { sensitive })`
   - 不是简单删除：有业务必要性的保留并记录理由，没必要的删除，显式敏感字段一律删
   - 每条决策进入 `audit`，作为审计材料
3. **标签偏差与样本选择偏差**
   - `relabel`：用客观后续绩效重定义标签，而不是历史录用决定（人的偏好不能当标签）
   - `trainPropensity` + `propensityWeights`：绩效只有被录用者才有，按入选概率倒数加权（IPW）修正，权重按 `clip` 截断
4. **分组评估** `groupMetrics` / `fairnessGaps`
   - 每个敏感属性组合单独算通过率、准确率；总体准确率会被多数群体拉高
   - 小样本给 Wilson 置信区间；缺口看人口统计平价差与机会均等差
5. **线上监控与路径取舍**
   - `driftCheck`：分组指标漂移超阈值报警；`monitoringCadence`：重算频率由数据更新速度定出
   - `pathDropFeatures`（删特征，快但治标）对比 `pathFairConstraint`（公平性约束训练，贵但治本），`comparePaths` 按 `效果分 - 成本权重 × 人日` 选路

## 验收口径

`acceptanceCheck` 盯住三件事，误差均不得超过两成：

- 代理检测：应删的代理仍被保留的比例
- 标签定义：重标注与客观绩效基准不一致的比例
- 分组口径：分组通过率与参考实现的最大相对偏差

`determinismCheck` 保证同一批简历跑两次通过率完全一致（全模块纯函数、固定初始化、无随机数）。
