# cache

`node --test` 跑自检。

语义缓存（近似命中、阈值、LRU 淘汰、成本节省）之外，提供提示词版本失效能力：

- `buildCacheKey` 把版本号写进缓存键（`prompt:<name>:v<version>`），`keyIncludesVersion` 判断键内是否含版本号。
- 失效范围由「缓存键里是否包含版本号」决定：`staleKeys` 在版本变化时只挑出不带版本号的键要求主动失效；带版本号的键换版即天然失配。
- `createPromptCache` 包装语义缓存：写入按当前版本打键，`rollback` 切版本后新版本算出的结果不会再被读到，并报告失效条目数——解决「回滚只改了配置、前缀缓存里还是新版本结果」的问题。
