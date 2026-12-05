# router

`node --test` 跑自检。

模型路由。长度分流会把短而难的问题（「为什么……」）送给最弱的模型，因此主路径改为置信度路由，并补上阈值校准与成本权衡。

## 能力

- `pickModel` / `scoreComplexity`：按输入特征（长度、代码块、多步指令）的特征预估路由，保留作对照方案。
- `hasReasoningSignal` / `routeRequest`：语义判断，短问题带推理意图直接升级，不等置信度。
- `confidenceRoute`：小模型先答、看校准后置信度决定是否升级；`calibration` 解决原始置信度普遍偏低导致的过度升级。
- `escalationRate(samples, threshold)`：升级率 = 置信度低于阈值的请求数 / 总请求数。
- `calibrateThreshold(samples, targetRate)`：按目标升级率反推阈值（最近秩分位数，纯函数、重放稳定），实际升级率相对误差控制在两成内。
- `thresholdByCost(missCost, falseAlarmCost)`：阈值 = 误升级代价 /（漏升级代价 + 误升级代价）；答错代价越高阈值越松。
- `thresholdByDomain`：事实型保守（易升级）、闲聊型激进（省钱）。
- `escalationCost`（升级率 × 单价差）、`savingsVsAllBig`（相对全走大模型的节省）、`expectedCost` / `tuneThreshold`（把答错代价计入，找成本-质量平衡点）。
- `retryGuard`：只按成本选模型会在小模型上反复重试，重试总价超过大模型价时报警。
- `compareStrategies`：特征预估（一次判断、准度低）与置信度先答（多一次调用、准度高）按「判断成本 / 准确率」排序。
- `replayConsistent`：同一批请求重放两次，校验路由结果完全一致。
- `withFallback` / `summarize`：降级链与路由统计。
