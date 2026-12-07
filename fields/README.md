# fields

业务场景驱动的**字段化摘要**。被上下文裁剪丢掉的轮次会压成摘要塞回对话，但摘要不能只保留话题——
本模块按业务场景指定必须保留的字段，用确定性规则抽取事实/数字/诉求/承诺，每条都带原始轮次，
可直接支撑 `context` 管线的轮次引用与误差验收。

## 为什么有这个模块

旧摘要生成没有指定保留什么，倾向于保留话题（「聊了用药和症状」），于是：

- 医疗场景：第 1 轮的「青霉素过敏」、第 5 轮的「血压 138/86、血糖 7.2」被压没；
- 客服场景：「明天发货」「48 小时内到账」这类承诺和订单号被压没。

字段清单由业务场景定出，抽取器即 schema：

| 场景 | 字段 |
| --- | --- |
| `medical` 医疗 | `allergy` 过敏史（含否定）、`condition` 病史/诊断、`medication` 用药与剂量、`number` 关键数值（血压/血糖/心率/体温）、`symptom` 症状 |
| `service` 客服 | `request` 诉求（退款/退货/改地址/催发货/投诉/转人工…）、`promise` 承诺（时限+动作规范化）、`order` 订单号 |

## 用法

```js
import { buildFieldSummary, evaluateFields } from './src/fields.mjs';
import { FIELD_CASES } from './data/field-cases.mjs';

const summary = buildFieldSummary(turns, 'medical');
// summary.text 可直接塞回上下文；summary.refs 是覆盖到的原始轮次
const report = evaluateFields(FIELD_CASES); // 字段误差/精确率/召回
```

约定：纯规则、无随机、无 IO；同一对话重放两次抽取结果一致。打断（`interrupted/complete:false`）
的轮次默认不进摘要。

## 自检与验收

- `node --test` 跑本模块自检；
- `node context/bench/acceptance.mjs` 跑跨模块三条误差线，字段线在 `fields/data/field-cases.mjs`
  的 12 条标注用例上要求误差 ≤ 20%（当前实测 0%）。
