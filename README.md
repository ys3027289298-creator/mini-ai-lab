# mini-ai-lab

AI 应用方向的模块集合。`node --test` 跑全部自检（当前 757 个用例）。

每个模块一个目录：`<name>/src/<name>.mjs` 纯函数实现、`<name>/test/<name>.test.mjs` 自检、
`<name>/README.md` 说明。约定：零依赖、无随机、无 IO（时间用注入的 `now`），
同一输入重放结果一致；中文注释对应真实事故与取舍。

## 上下文工程（长对话记忆与裁剪）

围绕「30 轮对话丢失第 1 轮过敏史」这一事故的完整改造，跨 5 个模块：

- [`context/`](context/README.md) — 编排层：相关性排序选轮（替代按轮数截断）、打断标记剔除与送达模型、
  端到端上下文组装、重放指纹、相关性裁剪 vs 摘要压缩的成本/完整度对照与选择；
  附标注语料 `context/data/dialogue-cases.mjs` 与验收脚本 `context/bench/acceptance.mjs`。
- [`fields/`](fields/README.md) — 业务场景字段化摘要：医疗保过敏史/病史/用药/数值/症状，
  客服保诉求/承诺/订单号；每条抽取带原始轮次，附 `fields/data/field-cases.mjs`。
- [`cache/`](cache/src/cache.mjs) — 新增 `createSessionCache`：摘要缓存键为会话编号、TTL 跟随会话。
- [`cite/`](cite/src/cite.mjs) — 新增轮次引用：`[n]` 编号与第 n 轮对应，`verifyRoundAnswer` 核对存在性与证据重合。
- [`memory/`](memory/src/memory.mjs) — 新增 `classifyStability` / `createTieredMemory`：稳定偏好/病史进长期跨会话，
  临时诉求留会话内。

验收（三条误差线均要求 ≤ 20%，重放两次上下文一致；当前标注语料实测均为 0%）：

```bash
npm test                 # 全部模块自检
npm run acceptance       # 上下文工程三误差线 + 重放 + 策略对照报告
node context/bench/acceptance.mjs
```

## 其他模块

agent / asr / benchmark / bias / billing / budget / cache / chunk / cite / classify / codegen /
conversation / dialog / distill / embed / emotion / eval / factcheck / fallback / finetune /
grounding / guard / intent / keyword / latency / math / memory / ner / ocr / outline /
paraphrase / persona / planner / prompt / promptver / redteam / rerank / rescore / retrieve /
router / safety / segmenter / sentiment / simplify / slot / speech / stream / summarize /
tableqa / template / title / tokenize / translate / tts / vectorize / vision。
