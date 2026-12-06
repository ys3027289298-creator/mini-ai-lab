# outline

文档目录（TOC）生成：把服务端存储的技术文档解析成侧边栏大纲。

## 能力

- `parseDocument(text, options)`：宽容解析标题，返回 `{ toc, flat, skipped, placeholders, diagnostics, stats, invariant }`。
  - 规范 ATX 标题（标题含冒号也不丢）；
  - 引用块内标题（`> # 标题`，支持多层嵌套）；
  - 粗体整行列表项标题（如 `- **接口：获取用户信息**`）按格式信号提升为候选，标记 `inferred` 并写诊断留痕；
  - 代码围栏（```` ``` ```` / `~~~`）内的 `#` 注释不是标题；
  - 跳级建树自动补齐占位层级（H2→H4 补占位 H3），真实标题不丢弃；
  - 编号以正文手写编号为准（`3.1`、`第三章`、`一、` 等），正文无编号才按层级生成；
  - 勾稽式：`tocCount + skippedCount === candidateTotal`；漏检率 = `skipped / candidateTotal`；
  - 纯函数、同文两次解析结果深相等（确定性）。
- `legacyParse(text)`：事故时旧生成器的忠实重建（行首 `#` 严格匹配、不认引用/列表、跳级整节丢失），仅用于事故复现与对照。
- `validateConformance(text)`：「强制规范 + 校验拦截」路线的规范校验，产出 `blockquote-heading` / `level-jump` / `list-title-as-item` 违规与修复建议。
- `build / numbering / limitDepth / flatten`：既有层级构建、点分编号、深度截断、扁平化 API，行为保持兼容。
- `reinitExpandedState(toc, previousKeys, { maxDepth, keyOf })` / `initExpandedState`：目录重建后重新初始化侧边栏展开状态，保留合法旧 key、补默认展开、丢弃失效 key。
- `evaluate()`（`eval/evaluate.mjs`）：在固定语料上对照两条路线的完整率与作者负担，并计算跳级/引用/编号/冒号四类焦点误差率与确定性。

## 目录

```
outline/
├── src/outline.mjs              # 解析、建树、编号、侧边栏状态、指标
├── test/outline.test.mjs        # 既有单元测试
├── test/outline-feedback.test.mjs # 反馈任务回归测试（事故契约 + 门槛）
├── fixtures/                    # 三份事故文档重建样本 + 编号对照 + corpus.json 标准答案
├── eval/evaluate.mjs            # 两路线指标评估（写 artifacts/outline-eval.json）
└── verify.mjs                   # 故事级核验（写 artifacts/outline-verification.json）
```

## 自检

```bash
node --test outline/test/   # 模块测试
bash verify.sh              # 全仓测试 + 指标评估 + 故事核验（仓库根）
```

结论：选定「宽容解析 + 跳过记录」路线——固定语料完整率 46/46=100%（对照严格路线 34/46≈73.9%），
强制作者编辑 0 次（对照 10 次、拦截 3 份文档），跳级/引用/编号/冒号焦点误差率均为 0（门槛 20%），31 次确定性检查全部一致。
