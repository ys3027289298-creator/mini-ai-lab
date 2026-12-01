# rerank

重排：分数变换、阈值截断、多样性惩罚、确定性排序、采样/用户分桶模式。

- `node --test`（或 `npm test`）跑全部自检。
- 确定性改造的决策、tie-breaker 规则与 20% 效果损失门禁见 [DESIGN.md](./DESIGN.md)。
- 验收与效果验证：`npm run verify:rerank`（同一批查询重排两次顺序一致 + 乱序不变 + NDCG/多样性基准 + 损失门禁，报告在 `artifacts/rerank-verification.json`）。

核心入口：

```js
import { rerankBatch, batchOrderKeys } from './src/rerank.mjs';

// 默认 mode='deterministic'：关采样 + 稳定 tie-break，同批查询两次结果相同
const orders = batchOrderKeys(queries);
```
