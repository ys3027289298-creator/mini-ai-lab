# fallback

模型降级。`node --test` 跑自检。

- 触发：主模型限流 `429`（另含 `408/504/5xx`）才降级，4xx 直接失败。
- 显式降级：`markDegraded` 把降级状态写进响应体（`fallback.label` 给出「简版回答/备用模型回答」），界面可见，不只记日志。
- 提示词跟模型走：按 3 个能力档位（`TIER_PRESETS`）绑定系统提示与上下文预算，弱模型指令更明确、上下文更短；`bindPrompt` 取绑定，`fitContext` 裁剪上下文。
- 比例预算：`createRatioBudget` 按降级请求 / 总请求（默认上限 20%，滚动窗口）控制，超预算真拒绝（`fallback_budget_exceeded`）。
- 总时长预算：`runWithFallback` 每跳前检查 `timeoutMs`，超时即停（`timeout_budget_exceeded`），避免多级备用等待之和超过直接失败。
- 策略对照：`evaluatePolicy` / `choosePolicy` 对自动降级与客户端重试各算成功率与响应时长，按两项排序选一个。
- 确定性：时钟可注入，同一串限流场景重放两次得到相同的降级次数。

三个关键判据作为常量导出：`TRIGGER_STATUS`、`CAPABILITY_TIERS`、`DEFAULT_FALLBACK_BUDGET_RATIO`。
