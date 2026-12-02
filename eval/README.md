# eval

`node --test` 跑自检。

## 指标与显著性

- `precision / recall / f1`：分类指标，零分母返回 0。
- `byGroup(cases, metric)`：按 `group` 聚合分数并按升序返回（最差组在前）。
- `regressions(oldRuns, newRuns, { maxDrop })`：新版本在任意分组掉分超过阈值就报。
- `significant(a, b, { threshold })`：两比例 z 检验，`|Δ|/SE > 1.96` 才算显著。

## 确定性评分

- `normalizeAnswer(text)`：小写 + 去空白/标点；`exactMatch` / `normalizedMatch` 两种判分。
- `scoreCases(cases, predict, { scorer })`：逐例调用 `predict(c)` 判分，返回 `{ n, correct, score, results }`；无随机无副作用，同一批用例跑两次结果一致。

## 样本量下限（由最小可检测提升反推，n ∝ 1/δ²）

- `normInv(p)`：标准正态分位数（Acklam 逼近）。
- `sampleSizeMargin({ p=0.5, delta=0.01, alpha=0.05 })`：置信半宽公式 `n = ⌈z²p(1-p)/δ²⌉`。δ=1pp、p=0.5、95% → **n=9604**；δ=2pp → 2401；δ=0.5pp → 38415。
- `sampleSizeImprovement({ p0, delta, alpha, power, oneSided })`：单组新样本对比固定基线、带功效的口径（p0=0.73、δ=1pp、80% 功效 → n=15359）。
- `sampleSizeTwoProportions({ p1, p2, alpha, power })`：两组 A/B 每组样本量（p=0.73/0.74 → 每组 30575）。
- `detectableDelta({ n, p, alpha })`：反函数，给定 n 求可压住的最小半宽。

## 差距分解与评测方式对照

- `decomposeGap(stages, { targetScore, tolerance })`：按控制顺序给锚点分数，相邻差即每个因素单独控制后的贡献；末段对线上目标的差记为残差，返回 `items / sumDeltas / totalGap / closureError / closed`。事故复盘 0.89→0.79→0.73→0.71 拆成 0.10+0.06+0.02=0.18，闭环误差 0。
- `scoreDrift({ scores, truth })`：上报序列相对真实水平的 RMS 漂移与平均偏差。
- `comparabilityLoss(periods)`：相邻两期分数差的抽样 SE；同一固定集 `paired:true` 且确定性判分记 0。
- `idTurnover(idSets)`：相邻期样本 id 的平均 Jaccard 流失率。
- `compareEvalModes(modes, { delta=0.01 })`：对固定集/新采样两种方式算 `drift` 与 `comparabilityLoss`，两项各排名次、并列按归一风险 `(drift+comp)/δ` 排序，返回 `modes`（含名次）与 `choice`。

端到端的事故复现与报告在 `../evalgap/`。
