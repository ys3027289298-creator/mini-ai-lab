# loan

服务端贷款还款计算模块，支持两种还款方式：

- `equal_installment` 等额本息：每期还款额固定，月供由年金公式计算。
- `equal_principal` 等额本金：每期偿还固定本金，利息随剩余本金递减。

`node --test loan/test/loan.test.mjs` 运行本模块自检；在仓库根目录执行 `npm test` 运行全部模块自检。

## 单位约定

输入的 `annualRate` 是年化利率的小数形式，`0.049` 表示年利率 4.9%。百分数可以用 `annualRateFromPercent(4.9)` 转换。月利率在每条计算路径内部由 `annualRate / 12` 得到，`calculateEqualInstallment` 与 `calculateEqualPrincipal` 各自独立归一化参数，不共享可变的利率变量。

金额在账目层一律使用整数分：`principalCents` 为正整数分，也可以传 `principalYuan`（字符串或数字），由 `yuanToCents` 按十进制精确换算。展示用 `centsToYuan` 格式化为两位小数。

## 精度与舍入

公式中间量使用 `Fixed` 定点小数，内部以 BigInt 保存 18 位小数标度，乘除按四舍五入回到同一标度；乘方按还款月数逐次定点相乘。中间结果的有效位数比最终到分的结果多六位以上，几百期乘方的累积误差不会影响到分的账目。

每一期的利息按期初剩余本金乘以月利率后四舍五入到分。最后一期是残差期：

- 等额本息的展示月供 `monthlyPaymentCents` 是高精度年金结果四舍五入到分的值。客户看到的月供保留两位小数；合同总额按展示月供乘以期数确定，即 `totalPaymentCents = monthlyPaymentCents * months`。前若干期按展示月供还款，最后一期的还款额按“合同总额减去前面各期之和”的残差确定，最后一期还清全部剩余本金，逐期舍入累积的误差由本期吸收，期末余额为零。
- 等额本金每期本金取 `本金 / 期数` 四舍五入到分，最后一期本金等于本金总额减去前面各期还本之和；利息按同一规则逐期计算，最后一期随剩余本金结清。小额本金配超长期限时，每期还本自动改用向下取整，差额全部进入尾期残差。

`verifySchedule(schedule)` 逐期核对“还款额等于利息加本金”、剩余本金链条、本金与利息合计、以及最后一期残差规则。`createContractTable()` 写入合同表之前强制执行对账，对账失败不允许落表。

## 边界

- 年化利率为 0 时走零利率专用路径，只摊本金，不进入年金公式，避免分母 `(1+r)^n - 1` 为零。
- `months` 必须是正整数；期限为 0、负数或小数抛出 `LoanCalcError`（code 为 `INVALID_MONTHS`）。
- 本金、利率、还款方式、利率策略等非法参数同样抛出带 code 的 `LoanCalcError`，在入口处失败。

## 提前还款与利率选择

`applyPrepayment(contract, { afterPeriod, amountCents, newAnnualRate })` 先按原计划推进 `afterPeriod` 期取得剩余本金，冲减提前还款金额后，用剩余期数重新生成独立的还款计划，不修改原合同与原计划。

重算使用的利率只从合同的结构化字段 `ratePolicy` 读取：

- `original_rate`（缺省值，对应合同的一般约定）：剩余本金按原年化利率计算。
- `repricing`：合同约定重新定价，必须在 `prepayment.newAnnualRate` 或 `contract.repricedAnnualRate` 提供新年化利率，否则抛出 `MISSING_REPRICED_RATE`。

合同正文 `termsText` 等自然语言字段不参与利率判定。提前还款金额达到剩余本金时返回 `{ kind: 'settled', settlementCents }` 的结清结果。

## 合同表

`createContractTable()` 返回一个内存合同表（生产环境替换为数据库表）：`insert(contract)` 在服务端完成计算与对账后保存合同和完整还款计划，`get(id)`、`list()`、`has(id)` 用于读取。

## 用法示例

```js
import { calculateLoan, applyPrepayment, createContractTable } from './loan/src/loan.mjs';

const schedule = calculateLoan({
  method: 'equal_installment',
  principalCents: 100_000_000, // 100 万元（整数分）
  annualRate: 0.049,            // 年化 4.9%
  months: 360,
});
// schedule.monthlyPaymentCents === 530727，即展示月供 5307.27 元
// schedule.totalPaymentCents === 191061720，即合同总额 1910617.20 元

const table = createContractTable();
const record = table.insert({
  id: 'LOAN-2026-0001',
  method: 'equal_installment',
  principalCents: 100_000_000,
  annualRate: 0.049,
  months: 360,
  ratePolicy: 'original_rate',
});

const afterPrepay = applyPrepayment(record, { afterPeriod: 12, amountCents: 10_000_000 });
// afterPrepay.schedule 是剩余 348 期的新计划
```
