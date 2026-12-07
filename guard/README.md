# guard

输出护栏。规则分两类：`block` 判（任何一条命中整条拦掉）、`redact` 改（命中片段打码），两类分开维护。

- `screen(text, ruleset)` 完整管线，先判后改：判的循环全部跑完再统一改写，边判边改会让改写后的星号吞掉判定的命中
- `redact` 多段命中按位置倒序替换，正序会让后一段位置偏移
- `ruleset(rules, version)` 规则带版本，版本号随发布递增
- `logHits` 日志记规则编号、位置、长度、版本，不记内容本身
- `evaluate(rules, samples, threshold = 0.02)` 拿正常样本算误伤率，超阈值要收窄规则
- `regression(rules, cases)` 回归集覆盖每类规则的正反例，覆盖率 = 用例数 / 规则数
- 匹配前清零 `lastIndex`，同一输入跑两次判定一致

`node --test` 跑自检。
