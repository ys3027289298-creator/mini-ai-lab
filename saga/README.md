# saga

补偿事务（Saga）编排器：每步一对正向操作与补偿动作，正向失败时按稳定逆序补偿已成功前缀。`node --test` 跑自检（`saga/test/saga.test.mjs`，29 个用例）。

题面要求的三个结论数（`saga/src/saga.mjs` 导出，均可在 `runSaga` / `assessChain` 覆盖）：

- 补偿成功率下界 `COMPENSATION_SUCCESS_LOWER_BOUND = 0.95`。按题面模型，链式失败乘积写成「单步失败率 p × 需要补偿的步数 n」；取 p = 0.01、n = 5，成功率下界 `1 - p*n = 0.95`。
- 重试次数上限 `MAX_RETRIES = 3`。正向步骤在首次执行之外最多重试 3 次（共 4 次调用），指数退避；`error.retryable === false` 或参数类错误不重试。补偿动作不静默重试：失败即记人工清单并继续补偿前面的步骤。
- 前滚判据 `ROLL_FORWARD_PRODUCT_LIMIT = 0.05`。剩余链 `p*n <= 0.05`（成功率下界不低于 0.95）才继续补偿/前滚；乘积超过阈值时 `assessChain` 给出 `short_transaction_manual` 建议，`runSaga(plan, { chainLimitAction: 'reject' })` 会在任何副作用前返回 `chain_too_long`，即改成短事务加人工而不是加长补偿链。

其余题面机制：

- 两类步骤分开：`compensable: false` 的不可补偿步骤（发邮件、无反向接口的第三方）由 `safetyPartition` 稳定移到链尾，或用 `precheck` 在所有正向动作之前做预检查；预检查失败返回 `precheck_failed`，零副作用。
- 补偿带版本号：步骤正向写经 `VersionedStore.mutate` 拿到 `{ id, version }` receipt，补偿必须经 `VersionedStore.compensate(id, receipt, inverse)`；记录版本已被后续步骤改动时抛 `VersionConflictError`，编排器把它聚合成 `version_conflict` 人工项，绝不只按主键把逆向操作盖到错误版本上。
- 补偿失败不卡死：每个补偿失败/版本冲突/不可补偿残留都进入结果 `manualItems`（含 `kind`、`stepId`、错误与版本），可同时写入 `createManualQueue`；后续步骤的补偿照常执行，最终状态为 `needs_manual` 而非整体 `failed`。
- 顺序稳定：补偿逆序只由步骤的显式 `order`（数组缺省用下标；键值表缺省按 id 字典序）决定，排序键与步骤表插入/遍历顺序无关。同一失败序列用不同顺序的步骤表重放，`result.order.compensation` 逐 id 相同（见测试「同一失败序列重放两次」）。

最小用法：

```js
import { runSaga, VersionedStore } from './src/saga.mjs';

const result = await runSaga([
  { id: 'createOrder', order: 1, run: (ctx) => ctx.store.mutate('order:1', () => ({ status: 'created' })),
    compensate: (ctx, receipt) => ctx.store.compensate('order:1', receipt, () => null) },
  { id: 'sendEmail', order: 2, compensable: false,
    precheck: async () => { /* 校验收件人/渠道 */ },
    run: async () => { /* 发邮件，不可撤回 */ } },
], { store: new VersionedStore() });
// result.status: success | precheck_failed | chain_too_long | failed | compensated | needs_manual
// result.order.compensation: 稳定逆序的步骤 id；result.manualItems: 待人工处理清单
```
