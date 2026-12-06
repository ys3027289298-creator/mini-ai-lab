# summarize

- `summarize.mjs`：短文本抽取式摘要（句子打分、去重、长度控制）。
- `longdoc.mjs`：长文档摘要。两阶段（先抽全局要点，再回原文找支撑）、压缩比规划（按容量与冗余度选整体/单轮/map-reduce）、要点覆盖率与无支撑说法评价。

`node --test` 跑自检。
