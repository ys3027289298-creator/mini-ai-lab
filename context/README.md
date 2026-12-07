# context

长对话上下文工程的编排层。把「按轮数截断、超过十轮丢最早」换成题目要求的完整管线：

```
历史轮次 ── 打断标记识别（incomplete 不参与语义关联，标记送入模型）
        ── 相关性打分（中文二元组+词余弦 / 查询覆盖 / 医疗药品类别桥接）
        ── 相关性排序取 topK（同分按原始轮次，确定性 tie-break）
        ├─ 选中轮次：原文按轮序入模，行首 [n] 编号与第 n 轮对应
        └─ 未选中完整轮：fields 场景字段摘要（会话缓存，键=sessionId，TTL 跟会话）
长期记忆（memory 分层）作为独立稳定块注入；输出 messages + 渲染文本 + 指纹 + 统计
```

## 关键设计对应

| 题目要求 | 实现 |
| --- | --- |
| 进入上下文的轮次由相关性排序后取前若干，而非时间最近 | `rankTurns` / `selectByRelevance`，式子见 `context.mjs` 头注释 |
| 早期关键信息（第 1 轮过敏史）能留住 | 相关性 + 医疗药品类别桥接（阿莫西林↔青霉素类）+ 字段摘要 + 长期记忆四重保障 |
| 被丢轮次压成字段摘要，字段清单按业务场景 | 组合 `../fields`（医疗/客服 schema） |
| 摘要缓存键是会话编号、过期跟随会话 | `../cache` 的 `createSessionCache`，`assembleContext` 按 `sessionId` 复用并按 `coversUpTo` 失效 |
| 回答带引用编号、与原始轮次对应、可核对 | 轮次表 + `../cite` 的 `verifyRoundAnswer`（编号存在性 + 证据重合） |
| 打断轮标记不完整、不参与语义关联、标记给模型 | `markTurnInterrupted` / `isIncompleteTurn`；管线剔除候选、生成 system 标记与通知 |
| 跨会话保留稳定信息 | 与 `../memory` 的 `createTieredMemory` 对接，`longTermFacts` 注入 |
| 相关性裁剪 vs 摘要压缩：各算成本与完整度再选 | `evaluatePolicy` / `comparePolicies` / `choosePolicy`（完整度门槛 0.8，达标取低成本） |
| 三误差 ≤ 20%、重放两次上下文相同 | `pruningReport` / `interruptReport` + `../fields/evaluateFields` + `contextFingerprint` |

## 用法

```js
import { assembleContext, contextFingerprint } from './src/context.mjs';
import { createSessionCache } from '../cache/src/cache.mjs';

const bundle = assembleContext({
  sessionId: 'sess-1',
  turns,            // [{ round, role, text, interrupted?, complete? }]
  query: '我现在能吃阿莫西林吗？',
  scenario: 'medical',
  topK: 6,
  summaryCache: createSessionCache({ ttlMs: 30 * 60_000 }),
  longTermFacts: [{ text: '用户对青霉素过敏', source: '长期记忆' }],
});
// bundle.contextText 直接作为对话接口的上下文；bundle.messages 是 chat 形态
contextFingerprint(bundle); // 重放一致性哈希
```

## 验收

```bash
node context/bench/acceptance.mjs   # 三条误差线 + 重放 + 策略对照，全过退出码 0
node --test context/test/context.test.mjs
```

标注语料在 `context/data/dialogue-cases.mjs`（30 轮旗舰事故、9 条裁剪用例、3 组打断用例）
与 `fields/data/field-cases.mjs`（12 条字段用例）。当前实测三条误差线均为 0%（门槛 20%），
旗舰对话重放指纹一致。
