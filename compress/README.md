# compress

向量压缩：PCA 降维 + 标量量化，压缩率与召回损失一起评估。

- `fitPCA` / `project` / `reconstruct`：降维与重建，`discardedVarianceRatio` 给出被丢弃方差占比（召回损失的上界估计）
- `fitQuantizer` / `quantize` / `dequantize`：数值范围按百分位截断估计，避免离群点带偏步长；范围内误差上界 = 步长 / 2
- `compressVectors`：支持 `pca-first` 与 `quantize-first` 两种顺序，结果不同
- `compressionRatio` / `recallAtK`：压缩率 = 原始字节 / 压缩后字节，召回 = 压缩后 top-k 与原始 top-k 的交集占比
- `planCompression(vectors, { targetDim, bits, maxRecallLoss })`：从目标维度起向上调维度，返回第一个满足召回损失上界的参数；全程固定种子、等距抽样，同一数据集跑两次给同样参数

`node --test` 跑自检。
