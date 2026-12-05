# cache

`node --test` 跑自检。

语义缓存（余弦近似命中、阈值、容量淘汰、按 key 失效、节省统计）。

## 模型隔离

同一输入走不同模型会得到不同答案，缓存按输入做键、不区分模型时，小模型的结果会被本该走大模型的请求直接命中。

- `cacheKey(inputKey, model, namespace?)`：缓存键组成 = 命名空间 + 模型标识 + 输入指纹；缺模型退到 `default` 空间。
- `store(vec, value, key, model)` / `lookup(vec, model)`：条目带模型标识，命中要求相似度过阈值**且**模型一致；不同模型等于各自独立的缓存空间。
- `invalidate(key, model?)`：给模型标识只清该空间，不给则清所有同名 key。
