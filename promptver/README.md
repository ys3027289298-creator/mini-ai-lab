# promptver

`node --test` 跑自检。

提示词版本管理，对应四条规则：

- **版本可追溯**：`publish` 只追加不覆盖，`release` 记录每次生效的版本号、内容指纹（FNV-1a）、时间和操作人；线上行为由生效版本决定，回滚（重新激活旧版本）同样留痕，出问题能定位到具体版本。
- **版本粒度**：`splitSections` / `changeUnits` 支持整份或按 `##` 小节出版本；`recommendGranularity` 在多小节局部改动时建议小节粒度，`versioningCost` 给出条目成本（小节数 × 发布轮次）——细则可控但成本高。
- **两种管理方式**：`BACKENDS.code`（跟着代码走，可追溯但要发版）与 `createConfigRegistry` 配置中心模式（指针热切换、灵活，但历史靠 `release` 日志自己建）。
- **可重放**：`createRng` / `replaySeed` 让同一版本重放的抽样序列完全一致，`replayDistribution` + `tvd` + `replayConsistent` 校验同一份提示词重放两次给出同样的输出分布（容差默认两成）。
