# chunk

`node --test` 跑自检。

## 切分策略

| 函数 | 边界依据 | 适用 |
| --- | --- | --- |
| `fixedChunks` | 固定长度 + 重叠 | 基线，会切断句子 |
| `paragraphChunks` | 空行分段，超长再按句 | 便宜，但长段内的主题切换会漏 |
| `semanticChunks` / `semanticPlan` | 结构标记优先，超长段落内按句子向量相似度骤降 | 语义完整，按需付费 |

## 语义切分

```js
import { semanticPlan, semanticChunks, compareStrategies } from './src/chunk.mjs';

semanticChunks(text, { maxLen: 800, minLen: 200 });
```

- **粒度判据**：`maxLen` 是块长软上限，加到这一句会超就先断；`minLen` 是下限，短于此不认
  语义/段落边界，避免把一句话切碎。落在段落边界上的块可直接按段落成块。
- **边界检测**：在超过 `maxLen` 的段落内，算相邻句子的余弦相似度；`sim < similarityFloor`
  或相对上一条跌幅 `>= dropRatio` 即断。`splitSentences` 保留原文偏移，小数点不断句。
- **结构优先**：`isHeading` 认 Markdown 标题和中文章节标题（`# …`、`第一章`）。标题句
  直接开新节且不参与向量比较——API 文档里相邻条目的语义差异大，按相似度切会把它们拆散。
- **代价上界**：`costUpperBound(sentences, dims, { maddCost })` 给 `2 · 句子数 · 维度 · 单次乘加开销`
  （嵌入 + 相邻扫描）。`shouldRunSemantic({ …, budgetMs, queriesPerSec })` 把上界与
  `budgetMs / queriesPerSec` 比较，超了就不做语义切分、退回段落级。
- **确定性**：边界只由文本和选项决定，同一文档切两次结果一致（默认 `hashEmbed` 也是纯函数）。

## 方案对照

`compareStrategies(text, { reference, … })` 同时跑两种方案并算边界 F1：

- `vector`：只用相邻句向量，不做结构优先；
- `hybrid`：结构标记优先，只有超长段落才做向量。

两者的 `extraCost` 只计额外的向量乘加开销（段落扫描两种方案都要做），再由
`rankByRatio` 按 `gain / extraCost` 排序选优。`gain` 是相对按段落切基线的 F1 提升；
`extraCost` 为 0 且有正增益时比值视为无穷好。
