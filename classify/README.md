# classify

分类上线后的不均衡与决策工程：

- `classWeights`：类加权权重 `w_c = N / (K * n_c)`，样本越少权重越大
- `reviewCost` / `pickThreshold` / `expectedLossCurve`：用人工复核成本量化业务代价，取期望损失最小的阈值，而非总体准确率最高
- `perClassThresholds` / `fbetaThreshold`：每类单独设阈值；资金类偏精确率（Fβ, β<1），安全类偏召回率（β>1）
- `decide`：支持单类阈值映射、多标签（阈值按因子整体下调）、互斥组约束（同组只留最高分）
- `strategyComparison`：加权训练（改模型、重训成本）与后处理调阈值（改输出、灵活性高）按训练成本与调整频次对照
- `numericTolerance` / `partitionTolerance` / `threeNumbersCheck`：权重、阈值、互斥组划分三个结论的两成容差校验
- `replayBatch`：同一批样本重放两次结果必须一致（确定性回归护栏）

`node --test` 跑自检。
