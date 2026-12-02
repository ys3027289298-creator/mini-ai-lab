# promptcfg

条目化提示词配置：规则冲突检测、查重、互斥附加片段按需注入、确定性拼装、维护方式选型。

- `findConflicts(rules, { threshold })`：主题词重合度超过阈值且结论相反的规则对
- `findDuplicates(rules)`：高重合但不矛盾的规则对，供自动去重
- `validateSnippets(snippets)` / `injectSnippet(snippets, intent)`：附加片段互斥校验与单片段注入
- `layout(rules)`：强约束放头尾、背景信息放中间
- `assemble({ rules, snippets, intent })`：确定性拼装，同配置重放两次结果一致
- `rankStrategies` / `chooseStrategy`：整段文本 vs 条目化配置，按冲突检出率与维护成本排序

`node --test` 跑自检。
