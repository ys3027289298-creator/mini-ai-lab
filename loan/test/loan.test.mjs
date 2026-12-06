
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LoanCalcError,
  METHOD,
  RATE_POLICY,
  Fixed,
  yuanToCents,
  centsToYuan,
  annualRateFromPercent,
  monthlyRateOf,
  calculateEqualInstallment,
  calculateEqualPrincipal,
  calculateLoan,
  applyPrepayment,
  createContractTable,
  verifySchedule,
} from '../src/loan.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', 'src', 'loan.mjs'), 'utf8');

// 独立浮点参考，仅用于交叉核对展示月供到分的结果；生产代码不使用浮点乘方。
function annuityCentsFloat(principalCents, annualRate, months) {
  const r = annualRate / 12;
  const power = Math.pow(1 + r, months);
  return (principalCents * r * power) / (power - 1);
}

function lcg(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function expectLoanError(code, fn) {
  assert.throws(fn, (error) => error instanceof LoanCalcError && error.code === code);
}

test('百分数年化利率转小数，月利率是年化除以十二', () => {
  assert.equal(annualRateFromPercent(4.9), '0.049');
  const monthly = monthlyRateOf(0.049);
  assert.equal(monthly.toString(), '0.004083333333333333');
  assert.ok(Math.abs(Number(monthly.toString()) - 0.049 / 12) < 1e-18);
  // 月利率绝不能等于年化值本身
  assert.notEqual(monthly.toString(), '0.049');
});

test('定点小数不受二进制浮点误差影响', () => {
  assert.equal(Fixed.fromDecimal('0.1').add(Fixed.fromDecimal('0.2')).toString(), '0.3');
  assert.equal(Fixed.fromDecimal('1000000').mul(Fixed.fromInteger(100)).roundToInt(), 100000000);
});

test('元与分的换算按十进制精确进行', () => {
  assert.equal(yuanToCents('1000000'), 100_000_000);
  assert.equal(yuanToCents('5307.27'), 530_727);
  assert.equal(yuanToCents(100), 10_000);
  assert.equal(centsToYuan(530_727), '5307.27');
  assert.equal(centsToYuan(3_334), '33.34');
  assert.equal(centsToYuan(0), '0.00');
  assert.equal(centsToYuan(5), '0.05');
});

test('等额本息主夹具：100 万、年化 4.9%、360 期，月供 5307.27', () => {
  const schedule = calculateEqualInstallment({
    method: METHOD.EQUAL_INSTALLMENT,
    principalYuan: '1000000',
    annualRate: 0.049,
    months: 360,
  });
  assert.equal(schedule.monthlyPaymentCents, 530_727);
  assert.equal(centsToYuan(schedule.monthlyPaymentCents), '5307.27');
  assert.equal(schedule.periods.length, 360);
  assert.deepEqual(schedule.periods[0], {
    index: 1,
    paymentCents: 530_727,
    interestCents: 408_333, // 100 万 × 4.9%/12 = 4083.33
    principalCents: 122_394,
    balanceCents: 99_877_606,
  });
  assert.equal(schedule.totalPaymentCents, 191_061_720); // 5307.27 × 360
  assert.equal(schedule.totalInterestCents, 91_061_720);
  assert.equal(schedule.periods[359].balanceCents, 0);
  assert.equal(verifySchedule(schedule).ok, true);
  // 展示规则：合同总额以展示月供乘以期数为准
  assert.equal(schedule.totalPaymentCents, schedule.monthlyPaymentCents * schedule.months);
  // 与独立浮点参考在到分结果上一致
  assert.equal(Math.round(annuityCentsFloat(100_000_000, 0.049, 360)), 530_727);
});

test('利率单位回归：错误路径直接用年化值会得到约 49000 元月供', () => {
  const correct = calculateEqualInstallment({
    method: METHOD.EQUAL_INSTALLMENT, principalCents: 100_000_000, annualRate: 0.049, months: 360,
  });
  // 模拟事故代码：年化利率 0.049 没有除以十二，直接当作月利率代入年金公式
  const wrongMonthlyRate = 0.049;
  const wrongPower = Math.pow(1 + wrongMonthlyRate, 360);
  const wrongAnnualAsMonthly = (100_000_000 * wrongMonthlyRate * wrongPower) / (wrongPower - 1);
  assert.ok(wrongAnnualAsMonthly > 4_000_000); // 约 490 万分，即约 4.9 万元/月
  assert.equal(correct.monthlyPaymentCents, 530_727);
  assert.ok(correct.monthlyPaymentCents < wrongAnnualAsMonthly / 7);
  // 首期利息按月利率 4.9%/12 计算为 4083.33 元，而直接用年化值是 49000 元
  assert.equal(correct.periods[0].interestCents, 408_333);
  assert.equal(Math.round(100_000_000 * wrongMonthlyRate), 4_900_000);
});

test('几百期乘方的精度：600 期与 240 期夹具都与高精度参考对得上分', () => {
  const long = calculateEqualInstallment({
    method: METHOD.EQUAL_INSTALLMENT, principalCents: 50_000_000, annualRate: 0.035, months: 600,
  });
  assert.equal(long.monthlyPaymentCents, 176_600);
  assert.equal(Math.round(annuityCentsFloat(50_000_000, 0.035, 600)), 176_600);
  assert.equal(verifySchedule(long).ok, true);

  const mid = calculateEqualInstallment({
    method: METHOD.EQUAL_INSTALLMENT, principalCents: 200_000_000, annualRate: 0.0588, months: 240,
  });
  assert.equal(mid.monthlyPaymentCents, 1_419_051);
  assert.equal(centsToYuan(mid.monthlyPaymentCents), '14190.51');
  assert.equal(Math.round(annuityCentsFloat(200_000_000, 0.0588, 240)), 1_419_051);
});

test('等额本金主夹具：首月 6861.11，尾期本金吸收残差为 2776.98', () => {
  const schedule = calculateEqualPrincipal({
    method: METHOD.EQUAL_PRINCIPAL, principalCents: 100_000_000, annualRate: 0.049, months: 360,
  });
  assert.equal(schedule.monthlyPaymentCents, null);
  assert.deepEqual(schedule.periods[0], {
    index: 1,
    paymentCents: 686_111, // 2777.78 + 4083.33
    interestCents: 408_333,
    principalCents: 277_778,
    balanceCents: 99_722_222,
  });
  assert.equal(schedule.periods[359].principalCents, 277_698); // 1 亿 - 359 × 277778
  assert.equal(schedule.periods[359].interestCents, 1_134);
  assert.equal(schedule.periods[359].paymentCents, 278_832);
  assert.equal(schedule.periods[359].balanceCents, 0);
  assert.equal(verifySchedule(schedule).ok, true);

  // 月供逐期递减
  for (let i = 1; i < schedule.periods.length; i += 1) {
    assert.ok(schedule.periods[i].paymentCents < schedule.periods[i - 1].paymentCents);
  }
  // 最后一期 = 总额 - 前面各期之和
  const priorSum = schedule.periods.slice(0, -1).reduce((sum, row) => sum + row.paymentCents, 0);
  assert.equal(schedule.periods[359].paymentCents, schedule.totalPaymentCents - priorSum);
  // 本金合计恒定等于贷款本金
  assert.equal(schedule.periods.reduce((s, row) => s + row.principalCents, 0), 100_000_000);
  assert.equal(schedule.totalInterestCents, schedule.totalPaymentCents - 100_000_000);
});

test('等额本金路径同样使用月利率，首期利息是 4083.33', () => {
  const schedule = calculateEqualPrincipal({
    method: METHOD.EQUAL_PRINCIPAL, principalCents: 100_000_000, annualRate: 0.049, months: 360,
  });
  assert.equal(schedule.periods[0].interestCents, 408_333);
  assert.notEqual(schedule.periods[0].interestCents, 4_900_000);
});

test('零利率等额本息走专用路径：不可整除时最后一期吸收尾差', () => {
  const schedule = calculateEqualInstallment({
    method: METHOD.EQUAL_INSTALLMENT, principalCents: 10_000, annualRate: 0, months: 3,
  });
  assert.equal(schedule.monthlyPaymentCents, 3_333); // 100 元 / 3 = 33.333... 展示 33.33
  assert.deepEqual(schedule.periods.map((r) => r.paymentCents), [3_333, 3_333, 3_334]);
  assert.deepEqual(schedule.periods.map((r) => r.interestCents), [0, 0, 0]);
  assert.deepEqual(schedule.periods.map((r) => r.balanceCents), [6_667, 3_334, 0]);
  assert.equal(schedule.totalPaymentCents, 10_000); // 总额恒定为本金
  assert.equal(verifySchedule(schedule).ok, true);
});

test('零利率等额本息可整除时每期相等', () => {
  const schedule = calculateEqualInstallment({
    method: METHOD.EQUAL_INSTALLMENT, principalCents: 1_200_000, annualRate: 0, months: 12,
  });
  assert.equal(schedule.monthlyPaymentCents, 100_000);
  assert.ok(schedule.periods.every((r) => r.paymentCents === 100_000 && r.interestCents === 0));
  assert.equal(schedule.totalPaymentCents, 1_200_000);
});

test('零利率等额本金同样摊平且尾期吸收', () => {
  const schedule = calculateEqualPrincipal({
    method: METHOD.EQUAL_PRINCIPAL, principalCents: 10_000, annualRate: 0, months: 3,
  });
  assert.deepEqual(schedule.periods.map((r) => r.paymentCents), [3_333, 3_333, 3_334]);
  assert.ok(schedule.periods.every((r) => r.interestCents === 0));
  assert.equal(verifySchedule(schedule).ok, true);
});

test('零利率通过统一入口分发且月利率文本为 0', () => {
  const schedule = calculateLoan({ method: 'equal_installment', principalCents: 50_000, annualRate: '0', months: 6 });
  assert.equal(schedule.monthlyRate, '0');
  assert.equal(schedule.totalPaymentCents, 50_000);
  assert.equal(verifySchedule(schedule).ok, true);
});

test('期限为 1 时唯一一期同时是末期，本息一次结清', () => {
  const ei = calculateEqualInstallment({ method: METHOD.EQUAL_INSTALLMENT, principalCents: 100_000, annualRate: 0.049, months: 1 });
  assert.equal(ei.periods.length, 1);
  assert.deepEqual(ei.periods[0], {
    index: 1, paymentCents: 100_408, interestCents: 408, principalCents: 100_000, balanceCents: 0,
  });
  assert.equal(ei.totalPaymentCents, 100_408);

  const ep = calculateEqualPrincipal({ method: METHOD.EQUAL_PRINCIPAL, principalCents: 100_000, annualRate: 0.049, months: 1 });
  assert.equal(ep.periods[0].paymentCents, 100_408);
});

test('输入校验：零期限、非法本金、负利率、非法方式都就地报错并带错误码', () => {
  expectLoanError('INVALID_MONTHS', () => calculateLoan({ method: METHOD.EQUAL_INSTALLMENT, principalCents: 10000, annualRate: 0.05, months: 0 }));
  expectLoanError('INVALID_MONTHS', () => calculateLoan({ method: METHOD.EQUAL_INSTALLMENT, principalCents: 10000, annualRate: 0.05, months: -2 }));
  expectLoanError('INVALID_MONTHS', () => calculateLoan({ method: METHOD.EQUAL_INSTALLMENT, principalCents: 10000, annualRate: 0.05, months: 1.5 }));
  expectLoanError('INVALID_PRINCIPAL', () => calculateLoan({ method: METHOD.EQUAL_INSTALLMENT, principalCents: 0, annualRate: 0.05, months: 12 }));
  expectLoanError('INVALID_PRINCIPAL', () => calculateLoan({ method: METHOD.EQUAL_INSTALLMENT, principalCents: -100, annualRate: 0.05, months: 12 }));
  expectLoanError('INVALID_PRINCIPAL', () => calculateLoan({ method: METHOD.EQUAL_INSTALLMENT, principalCents: 1.5, annualRate: 0.05, months: 12 }));
  expectLoanError('INVALID_PRINCIPAL', () => calculateLoan({ method: METHOD.EQUAL_INSTALLMENT, annualRate: 0.05, months: 12 }));
  expectLoanError('INVALID_RATE', () => calculateLoan({ method: METHOD.EQUAL_INSTALLMENT, principalCents: 10000, annualRate: -0.01, months: 12 }));
  expectLoanError('INVALID_RATE', () => calculateLoan({ method: METHOD.EQUAL_INSTALLMENT, principalCents: 10000, months: 12 }));
  expectLoanError('INVALID_METHOD', () => calculateLoan({ method: 'interest_only', principalCents: 10000, annualRate: 0.05, months: 12 }));
  expectLoanError('INVALID_RATE_POLICY', () => calculateLoan({ method: METHOD.EQUAL_INSTALLMENT, principalCents: 10000, annualRate: 0.05, months: 12, ratePolicy: 'guess' }));
  expectLoanError('INVALID_INPUT', () => calculateLoan(null));
});

test('极端小额超长期限不崩溃：尾期残差保证账目恒等', () => {
  const ep = calculateEqualPrincipal({ method: METHOD.EQUAL_PRINCIPAL, principalCents: 10_000, annualRate: 0, months: 600 });
  assert.equal(verifySchedule(ep).ok, true);
  assert.equal(ep.periods.reduce((s, r) => s + r.principalCents, 0), 10_000);
  assert.ok(ep.periods.every((r) => r.paymentCents >= 0 && r.interestCents >= 0));

  const ei = calculateEqualInstallment({ method: METHOD.EQUAL_INSTALLMENT, principalCents: 10_000, annualRate: 0.0036, months: 12 });
  assert.equal(verifySchedule(ei).ok, true);
  assert.equal(ei.periods[11].balanceCents, 0);
});

test('确定性网格：两种方式在真实业务区间内逐期对账全部成立', () => {
  const rand = lcg(424242);
  const rates = [0, 0.0001, 0.0036, 0.0345, 0.049, 0.0588, 0.12];
  const monthChoices = [1, 2, 3, 12, 24, 36, 60, 120, 240, 360];
  for (let i = 0; i < 60; i += 1) {
    const principalCents = 100_000 + Math.floor(rand() * 990_000_000); // 1000 元 ~ 1000 万元
    const annualRate = rates[Math.floor(rand() * rates.length)] + (rand() - 0.5) * 0.002;
    const months = monthChoices[Math.floor(rand() * monthChoices.length)];
    for (const method of [METHOD.EQUAL_INSTALLMENT, METHOD.EQUAL_PRINCIPAL]) {
      const schedule = calculateLoan({ method, principalCents, annualRate: Math.max(0, annualRate), months });
      const check = verifySchedule(schedule);
      assert.ok(check.ok, `${method} P=${principalCents} r=${annualRate} n=${months}: ${check.errors.join('；')}`);
      assert.equal(schedule.periods.length, months);
      assert.equal(schedule.periods.at(-1).balanceCents, 0);
      // 最后一期残差规则
      const priorSum = schedule.periods.slice(0, -1).reduce((s, r) => s + r.paymentCents, 0);
      assert.equal(schedule.periods.at(-1).paymentCents, schedule.totalPaymentCents - priorSum);
      if (method === METHOD.EQUAL_INSTALLMENT && schedule.annualRate !== '0') {
        // 常规业务域内合同总额严格等于展示月供乘以期数
        assert.equal(schedule.totalPaymentCents, schedule.monthlyPaymentCents * months);
        const ref = Math.round(annuityCentsFloat(principalCents, Number(schedule.annualRate), months));
        assert.ok(Math.abs(schedule.monthlyPaymentCents - ref) <= 1,
          `月供与参考不符: ${schedule.monthlyPaymentCents} vs ${ref}`);
      }
    }
  }
});

test('提前还款按原利率重算剩余 348 期，新计划独立且对账通过', () => {
  const contract = {
    id: 'LOAN-TEST-1',
    method: METHOD.EQUAL_INSTALLMENT,
    principalCents: 100_000_000,
    annualRate: 0.049,
    months: 360,
    ratePolicy: RATE_POLICY.ORIGINAL,
  };
  const original = calculateLoan(contract);
  const balanceAfter12 = original.periods[11].balanceCents;
  const result = applyPrepayment(contract, { afterPeriod: 12, amountCents: 10_000_000 });

  assert.equal(result.kind, 'schedule');
  assert.equal(result.afterPeriod, 12);
  assert.equal(result.startPeriod, 13);
  assert.equal(result.remainingMonths, 348);
  assert.equal(result.remainingPrincipalCents, balanceAfter12 - 10_000_000);
  assert.equal(result.ratePolicy, RATE_POLICY.ORIGINAL);
  assert.equal(result.annualRateUsed, '0.049');
  assert.equal(result.monthlyRateUsed, original.monthlyRate);
  assert.equal(result.schedule.months, 348);
  assert.equal(result.schedule.principalCents, balanceAfter12 - 10_000_000);
  assert.equal(verifySchedule(result.schedule).ok, true);
  const refMonthly = Math.round(annuityCentsFloat(result.remainingPrincipalCents, 0.049, 348));
  assert.ok(Math.abs(result.schedule.monthlyPaymentCents - refMonthly) <= 1);
  assert.equal(centsToYuan(result.schedule.monthlyPaymentCents), '4768.45');

  // 原计划不被修改
  assert.equal(original.periods.length, 360);
  assert.equal(original.totalPaymentCents, 191_061_720);
  assert.equal(contract.schedule, undefined);
});

test('提前还款合同约定重新定价时使用结构化字段里的新利率', () => {
  const originalContract = {
    method: METHOD.EQUAL_INSTALLMENT, principalCents: 100_000_000, annualRate: 0.049, months: 360,
    ratePolicy: RATE_POLICY.ORIGINAL,
  };
  const repricingContract = {
    method: METHOD.EQUAL_INSTALLMENT, principalCents: 100_000_000, annualRate: 0.049, months: 360,
    ratePolicy: RATE_POLICY.REPRICING,
  };
  const original = calculateLoan(originalContract);
  const balanceAfter12 = original.periods[11].balanceCents;

  const atOriginal = applyPrepayment(originalContract, { afterPeriod: 12, amountCents: 10_000_000 });
  const atRepriced = applyPrepayment(repricingContract, {
    afterPeriod: 12, amountCents: 10_000_000, newAnnualRate: 0.0345,
  });

  assert.equal(atRepriced.ratePolicy, RATE_POLICY.REPRICING);
  assert.equal(atRepriced.annualRateUsed, '0.0345');
  assert.equal(verifySchedule(atRepriced.schedule).ok, true);
  assert.equal(centsToYuan(atRepriced.schedule.monthlyPaymentCents), '4027.24');
  // 利率下调后剩余月供更低
  assert.ok(atRepriced.schedule.monthlyPaymentCents < atOriginal.schedule.monthlyPaymentCents);
});

test('利率选择只读结构化字段：正文写着重新定价也不影响 original_rate 合同', () => {
  const contractWithProse = {
    id: 'LOAN-PROSE',
    method: METHOD.EQUAL_INSTALLMENT,
    principalCents: 100_000_000,
    annualRate: 0.049,
    months: 360,
    ratePolicy: RATE_POLICY.ORIGINAL,
    termsText: '本合同约定：如遇利率调整，剩余本金按重新定价后的利率执行。',
  };
  const result = applyPrepayment(contractWithProse, { afterPeriod: 12, amountCents: 10_000_000 });
  assert.equal(result.annualRateUsed, '0.049');
  assert.equal(centsToYuan(result.schedule.monthlyPaymentCents), '4768.45');

  const repricingWithoutRate = {
    method: METHOD.EQUAL_INSTALLMENT, principalCents: 100_000_000, annualRate: 0.049, months: 360,
    ratePolicy: RATE_POLICY.REPRICING,
  };
  expectLoanError('MISSING_REPRICED_RATE', () =>
    applyPrepayment(repricingWithoutRate, { afterPeriod: 12, amountCents: 10_000_000 }));
});

test('提前还款发生在放款当期与全额结清', () => {
  const contract = { method: METHOD.EQUAL_PRINCIPAL, principalCents: 100_000_000, annualRate: 0.049, months: 360 };
  const immediate = applyPrepayment(contract, { afterPeriod: 0, amountCents: 50_000_000 });
  assert.equal(immediate.kind, 'schedule');
  assert.equal(immediate.remainingMonths, 360);
  assert.equal(immediate.remainingPrincipalCents, 50_000_000);
  assert.equal(verifySchedule(immediate.schedule).ok, true);

  const original = calculateLoan(contract);
  const balanceAfter12 = original.periods[11].balanceCents;
  const settled = applyPrepayment(contract, { afterPeriod: 12, amountCents: balanceAfter12 });
  assert.equal(settled.kind, 'settled');
  assert.equal(settled.settlementCents, balanceAfter12);
});

test('提前还款参数非法时拒绝', () => {
  const contract = { method: METHOD.EQUAL_INSTALLMENT, principalCents: 10000, annualRate: 0.05, months: 12 };
  expectLoanError('INVALID_PREPAYMENT', () => applyPrepayment(contract, { afterPeriod: 12, amountCents: 100 }));
  expectLoanError('INVALID_PREPAYMENT', () => applyPrepayment(contract, { afterPeriod: -1, amountCents: 100 }));
  expectLoanError('INVALID_PREPAYMENT', () => applyPrepayment(contract, { afterPeriod: 0, amountCents: 0 }));
  expectLoanError('INVALID_PREPAYMENT', () => applyPrepayment(contract, { afterPeriod: 0 }));
  expectLoanError('INVALID_PREPAYMENT', () => applyPrepayment(contract, null));
});

test('合同表：服务端计算结果连同计划写入，落表前强制对账', () => {
  const table = createContractTable();
  const record1 = table.insert({
    id: 'C-001', method: METHOD.EQUAL_INSTALLMENT, principalCents: 100_000_000, annualRate: 0.049, months: 360,
  });
  const record2 = table.insert({
    method: METHOD.EQUAL_PRINCIPAL, principalYuan: '500000', annualRate: 0.035, months: 240,
  });
  assert.equal(table.size, 2);
  assert.equal(record1.id, 'C-001');
  assert.equal(record2.id, 'LOAN-000002');
  assert.equal(record1.schedule.monthlyPaymentCents, 530_727);
  assert.equal(table.get('C-001').totalPaymentCents, 191_061_720);
  assert.equal(table.list().length, 2);
  assert.ok(JSON.parse(JSON.stringify(record1)).schedule.periods.length === 360);
  assert.ok(table.has('LOAN-000002'));
  expectLoanError('CONTRACT_NOT_FOUND', () => table.get('NOPE'));
  expectLoanError('CONTRACT_DUPLICATE', () => table.insert({
    id: 'C-001', method: METHOD.EQUAL_INSTALLMENT, principalCents: 10000, annualRate: 0.05, months: 12,
  }));
});

test('两条路径参数分开传递：交错调用互不串值', () => {
  const first = calculateEqualInstallment({ method: METHOD.EQUAL_INSTALLMENT, principalCents: 100_000_000, annualRate: 0.049, months: 360 });
  const other = calculateEqualPrincipal({ method: METHOD.EQUAL_PRINCIPAL, principalCents: 50_000_000, annualRate: 0.12, months: 120 });
  const again = calculateEqualInstallment({ method: METHOD.EQUAL_INSTALLMENT, principalCents: 100_000_000, annualRate: 0.049, months: 360 });
  assert.equal(other.periods[0].interestCents, 500_000); // 50 万 × 12%/12 = 5000.00 元
  assert.equal(other.periods[0].paymentCents, 500_000 + Math.round(50_000_000 / 120));
  assert.deepEqual(again.periods, first.periods);
  assert.equal(again.totalPaymentCents, first.totalPaymentCents);
  // 两次取月利率得到独立对象，数值一致
  assert.equal(monthlyRateOf(0.049).toString(), monthlyRateOf(0.049).toString());
});

test('实现使用 BigInt 定点运算，核心计算不依赖 Math.pow 浮点乘方', () => {
  assert.ok(source.includes('BigInt'));
  assert.ok(source.includes('FIXED_SCALE'));
  assert.ok(!source.includes('Math.pow'));
});
