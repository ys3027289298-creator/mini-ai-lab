
// 贷款还款计算：等额本息（equal_installment）与等额本金（equal_principal）两条服务端计算路径。
// 所有金额在账目层使用整数分（cents）；公式中间量使用 BigInt 定点小数（18 位小数），
// 中间结果的有效位数比最终到分的结果多六位以上，避免几百次乘方的浮点累积误差。

export const METHOD = Object.freeze({
  EQUAL_INSTALLMENT: 'equal_installment', // 等额本息：每期还款额固定
  EQUAL_PRINCIPAL: 'equal_principal',    // 等额本金：每期本金固定，利息递减
});

// 提前还款后重新定价的利率选择，只从合同的结构化字段读取，不从合同正文猜测。
export const RATE_POLICY = Object.freeze({
  ORIGINAL: 'original_rate',   // 剩余本金按原合同利率（合同的一般约定）
  REPRICING: 'repricing',      // 合同约定重新定价，使用新利率
});

const FIXED_SCALE_DIGITS = 18n;
const FIXED_SCALE = 10n ** FIXED_SCALE_DIGITS;
const MAX_MONTHS = 1200; // 最长 100 年；题目场景的还款月数最多几百

export class LoanCalcError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LoanCalcError';
    this.code = code;
  }
}

// 非负整数除法的四舍五入（半数向上）。
function roundHalfUpMagnitude(num, den) {
  const quotient = num / den;
  const remainder = num % den;
  return remainder * 2n >= den ? quotient + 1n : quotient;
}

// 定点小数：内部以 BigInt 保存“乘以 10^18”后的整数，加减精确，乘除按四舍五入回到同一标度。
export class Fixed {
  constructor(scaled) {
    this.scaled = typeof scaled === 'bigint' ? scaled : BigInt(scaled);
  }

  static fromDecimal(value) {
    const text = typeof value === 'number' ? String(value) : String(value).trim();
    const matched = /^([+-]?)(\d+)(?:\.(\d+))?$|^([+-]?)\.(\d+)$/.exec(text);
    if (!matched) throw new LoanCalcError('INVALID_RATE', `无法解析的十进制数值: ${String(value)}`);
    const negative = (matched[1] ?? matched[4]) === '-';
    const integerDigits = matched[2] ?? '0';
    const fractionDigits = matched[3] ?? matched[5] ?? '';
    const fractionLength = fractionDigits.length;

    let scaledMagnitude;
    if (fractionLength <= Number(FIXED_SCALE_DIGITS)) {
      const paddedFraction = (fractionDigits + '0'.repeat(Number(FIXED_SCALE_DIGITS) - fractionLength))
        .slice(0, Number(FIXED_SCALE_DIGITS));
      scaledMagnitude = BigInt(integerDigits) * FIXED_SCALE + BigInt(paddedFraction || '0');
    } else {
      const numerator = BigInt(integerDigits) * (10n ** BigInt(fractionLength)) + BigInt(fractionDigits);
      const divisor = 10n ** BigInt(fractionLength - Number(FIXED_SCALE_DIGITS));
      scaledMagnitude = roundHalfUpMagnitude(numerator, divisor);
    }
    return new Fixed(negative ? -scaledMagnitude : scaledMagnitude);
  }

  static fromInteger(value) {
    return new Fixed(BigInt(value) * FIXED_SCALE);
  }

  static zero() {
    return new Fixed(0n);
  }

  static one() {
    return new Fixed(FIXED_SCALE);
  }

  get isZero() {
    return this.scaled === 0n;
  }

  add(other) {
    return new Fixed(this.scaled + other.scaled);
  }

  sub(other) {
    return new Fixed(this.scaled - other.scaled);
  }

  mul(other) {
    const product = this.scaled * other.scaled;
    const magnitude = product < 0n ? -product : product;
    const rounded = roundHalfUpMagnitude(magnitude, FIXED_SCALE);
    return new Fixed(product < 0n ? -rounded : rounded);
  }

  div(other) {
    if (other.scaled === 0n) throw new LoanCalcError('DIVISION_BY_ZERO', '定点除法的除数为零');
    const numerator = this.scaled * FIXED_SCALE;
    const denominator = other.scaled;
    const numeratorMagnitude = numerator < 0n ? -numerator : numerator;
    const denominatorMagnitude = denominator < 0n ? -denominator : denominator;
    const rounded = roundHalfUpMagnitude(numeratorMagnitude, denominatorMagnitude);
    const negative = (numerator < 0n) !== (denominator < 0n);
    return new Fixed(negative ? -rounded : rounded);
  }

  // 把当前定点值按四舍五入转成整数（金额单位为分时，得到整数分）。
  roundToInt() {
    const value = this.scaled;
    const magnitude = value < 0n ? -value : value;
    const rounded = roundHalfUpMagnitude(magnitude, FIXED_SCALE);
    return Number(value < 0n ? -rounded : rounded);
  }

  toString() {
    const negative = this.scaled < 0n;
    const magnitude = negative ? -this.scaled : this.scaled;
    const integerPart = magnitude / FIXED_SCALE;
    const fractionPart = (magnitude % FIXED_SCALE)
      .toString()
      .padStart(Number(FIXED_SCALE_DIGITS), '0')
      .replace(/0+$/, '');
    return `${negative ? '-' : ''}${integerPart.toString()}${fractionPart ? `.${fractionPart}` : ''}`;
  }
}

// 人民币元转整数分，按十进制字符串精确解析后四舍五入，不经过二进制浮点。
export function yuanToCents(yuan) {
  const cents = Fixed.fromDecimal(yuan).mul(Fixed.fromInteger(100)).roundToInt();
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    throw new LoanCalcError('INVALID_PRINCIPAL', `金额 ${String(yuan)} 换算成分后不是正整数`);
  }
  return cents;
}

// 整数分格式化为两位小数的元字符串，供客户展示使用。
export function centsToYuan(cents) {
  if (!Number.isInteger(cents)) throw new LoanCalcError('INVALID_AMOUNT', `金额分必须是整数，收到 ${String(cents)}`);
  const negative = cents < 0;
  const magnitude = Math.abs(cents);
  const yuan = Math.floor(magnitude / 100);
  const fen = magnitude % 100;
  return `${negative ? '-' : ''}${yuan}.${String(fen).padStart(2, '0')}`;
}

// 百分数形式的年化利率转小数：annualRateFromPercent(4.9) === '0.049'。
export function annualRateFromPercent(percent) {
  return Fixed.fromDecimal(percent).div(Fixed.fromInteger(100)).toString();
}

// 年化利率除以十二得到月利率。两条计算路径各自调用本函数，各自持有独立的月利率，
// 不共用任何可变变量，避免一条路径把年化值直接当月利率用而串到另一条路径。
export function monthlyRateOf(annualRate) {
  const annual = annualRate instanceof Fixed ? annualRate : Fixed.fromDecimal(annualRate);
  if (annual.scaled < 0n) throw new LoanCalcError('INVALID_RATE', '年化利率不能为负数');
  return annual.div(Fixed.fromInteger(12));
}

// 定点乘方：按还款月数逐次相乘，每一步都在 18 位标度上四舍五入。
// 标度带来的相对误差上界约为 月数 × 10^-18，几百次累积分毫不影响到分的结果。
function fixedPower(base, exponent) {
  if (!Number.isInteger(exponent) || exponent < 0) {
    throw new LoanCalcError('INVALID_MONTHS', `乘方次数必须是非负整数，收到 ${String(exponent)}`);
  }
  let result = Fixed.one();
  for (let i = 0; i < exponent; i += 1) result = result.mul(base);
  return result;
}

function roundHalfUpDivInteger(numerator, denominator) {
  return Number(roundHalfUpMagnitude(BigInt(numerator), BigInt(denominator)));
}

// 每期利息（整数分）= 期初剩余本金（分）× 月利率，四舍五入到分。
function interestCentsOn(balanceCents, monthlyRate) {
  return Fixed.fromInteger(balanceCents).mul(monthlyRate).roundToInt();
}

function normalizeLoanInput(input) {
  if (!input || typeof input !== 'object') {
    throw new LoanCalcError('INVALID_INPUT', '贷款参数必须是对象');
  }
  const method = input.method;
  if (method !== METHOD.EQUAL_INSTALLMENT && method !== METHOD.EQUAL_PRINCIPAL) {
    throw new LoanCalcError('INVALID_METHOD', `method 必须是 ${METHOD.EQUAL_INSTALLMENT} 或 ${METHOD.EQUAL_PRINCIPAL}，收到 ${String(method)}`);
  }

  let principalCents;
  if (input.principalCents !== undefined && input.principalCents !== null) {
    if (!Number.isInteger(input.principalCents) || input.principalCents <= 0) {
      throw new LoanCalcError('INVALID_PRINCIPAL', 'principalCents 必须是正整数（单位：分）');
    }
    principalCents = input.principalCents;
  } else if (input.principalYuan !== undefined && input.principalYuan !== null) {
    principalCents = yuanToCents(input.principalYuan);
  } else {
    throw new LoanCalcError('INVALID_PRINCIPAL', '必须提供 principalCents（整数分）或 principalYuan（元）');
  }

  const months = input.months;
  if (!Number.isInteger(months) || months <= 0) {
    // 期限为零或负数是无效合同，单独拒绝，不依赖公式在 n=0 时的极限行为。
    throw new LoanCalcError('INVALID_MONTHS', 'months 必须是正整数（还款月数至少为 1）');
  }
  if (months > MAX_MONTHS) {
    throw new LoanCalcError('INVALID_MONTHS', `months 不能超过 ${MAX_MONTHS}`);
  }

  const annualRate = input.annualRate;
  if (annualRate === undefined || annualRate === null || annualRate === '') {
    throw new LoanCalcError('INVALID_RATE', '必须提供年化利率 annualRate（小数形式，如 0.049 表示 4.9%）');
  }
  const annualFixed = annualRate instanceof Fixed ? annualRate : Fixed.fromDecimal(annualRate);
  if (annualFixed.scaled < 0n) throw new LoanCalcError('INVALID_RATE', '年化利率不能为负数');

  const ratePolicy = input.ratePolicy ?? RATE_POLICY.ORIGINAL;
  if (!Object.values(RATE_POLICY).includes(ratePolicy)) {
    throw new LoanCalcError('INVALID_RATE_POLICY', `ratePolicy 必须是 ${RATE_POLICY.ORIGINAL} 或 ${RATE_POLICY.REPRICING}，收到 ${String(ratePolicy)}`);
  }

  return {
    id: input.id ?? null,
    method,
    principalCents,
    months,
    annualFixed,
    annualRateText: annualFixed.toString(),
    monthlyRate: monthlyRateOf(annualFixed),
    ratePolicy,
  };
}

function makePeriod(index, paymentCents, interestCents, principalCents, balanceCents) {
  return { index, paymentCents, interestCents, principalCents, balanceCents };
}

// 对账校验：逐期核对“还款额=利息+本金”、剩余本金链条、合计与残差规则。
export function verifySchedule(schedule) {
  const errors = [];
  if (!schedule || typeof schedule !== 'object') return { ok: false, errors: ['还款计划不是对象'] };
  if (!Array.isArray(schedule.periods) || schedule.periods.length !== schedule.months) {
    errors.push(`期数 ${schedule?.months} 与 periods 长度 ${schedule?.periods?.length} 不一致`);
  }

  let sumPayment = 0;
  let sumPrincipal = 0;
  let sumInterest = 0;
  let balance = schedule.principalCents;

  (schedule.periods ?? []).forEach((row, i) => {
    for (const field of ['index', 'paymentCents', 'interestCents', 'principalCents', 'balanceCents']) {
      if (!Number.isInteger(row[field])) errors.push(`第 ${i + 1} 期字段 ${field} 不是整数`);
    }
    if (Number.isInteger(row.paymentCents) && Number.isInteger(row.interestCents) && Number.isInteger(row.principalCents)) {
      if (row.paymentCents !== row.interestCents + row.principalCents) {
        errors.push(`第 ${i + 1} 期还款额 ${row.paymentCents} 不等于利息 ${row.interestCents} 加本金 ${row.principalCents}`);
      }
    }
    if (row.index !== i + 1) errors.push(`第 ${i + 1} 期序号为 ${row.index}`);
    if (Number.isInteger(row.principalCents)) balance -= row.principalCents;
    if (row.balanceCents !== balance) errors.push(`第 ${i + 1} 期剩余本金 ${row.balanceCents} 与链条余额 ${balance} 不连续`);
    if (Number.isInteger(row.balanceCents) && row.balanceCents < 0) errors.push(`第 ${i + 1} 期剩余本金为负`);
    sumPayment += row.paymentCents ?? 0;
    sumPrincipal += row.principalCents ?? 0;
    sumInterest += row.interestCents ?? 0;
  });

  if (balance !== 0) errors.push(`期末剩余本金不为零，残差 ${balance} 分`);
  if (sumPayment !== schedule.totalPaymentCents) {
    errors.push(`各期还款合计 ${sumPayment} 与总额 ${schedule.totalPaymentCents} 不一致`);
  }
  if (sumPrincipal !== schedule.principalCents) {
    errors.push(`各期本金合计 ${sumPrincipal} 与贷款本金 ${schedule.principalCents} 不一致`);
  }
  if (sumInterest !== schedule.totalInterestCents) {
    errors.push(`各期利息合计 ${sumInterest} 与总利息 ${schedule.totalInterestCents} 不一致`);
  }

  const periods = schedule.periods ?? [];
  const last = periods[periods.length - 1];
  if (last) {
    const priorPaymentSum = periods.slice(0, -1).reduce((sum, row) => sum + (row.paymentCents ?? 0), 0);
    if (last.paymentCents !== schedule.totalPaymentCents - priorPaymentSum) {
      errors.push('最后一期还款额不是合同总额减去前面各期之和的残差');
    }
  }
  return { ok: errors.length === 0, errors };
}

function finalizeSchedule(params, monthlyPaymentCents, periods) {
  const totalPaymentCents = periods.reduce((sum, row) => sum + row.paymentCents, 0);
  const totalInterestCents = periods.reduce((sum, row) => sum + row.interestCents, 0);
  const schedule = {
    id: params.id,
    method: params.method,
    principalCents: params.principalCents,
    annualRate: params.annualRateText,
    monthlyRate: params.monthlyRate.toString(),
    months: params.months,
    ratePolicy: params.ratePolicy,
    // 等额本息的展示月供（两位小数对应的整数分）；等额本金每期递减，没有固定月供。
    monthlyPaymentCents: monthlyPaymentCents ?? null,
    firstPaymentCents: periods[0].paymentCents,
    lastPaymentCents: periods[periods.length - 1].paymentCents,
    totalPaymentCents,
    totalInterestCents,
    periods,
  };
  const check = verifySchedule(schedule);
  if (!check.ok) {
    throw new LoanCalcError('SCHEDULE_MISMATCH', `还款计划对账失败：${check.errors.join('；')}`);
  }
  return schedule;
}

// 等额本息年金公式（金额单位统一为分）：
// A = P * r * (1+r)^n / ((1+r)^n - 1)，r 为月利率。
function annuityPaymentCentsHigh(principalCents, monthlyRate, months) {
  const principal = Fixed.fromInteger(principalCents);
  const one = Fixed.one();
  const growth = one.add(monthlyRate);
  const power = fixedPower(growth, months);
  const numerator = principal.mul(monthlyRate).mul(power);
  const denominator = power.sub(one);
  return numerator.div(denominator);
}

// 零利率的等额本息专用路径：每期只摊本金，不调用年金公式，避免分母为零。
// 展示月供取 P/n 四舍五入到分；前 n-1 期按展示值还款，最后一期用本金总额减前期之和吸收尾差。
function buildZeroRateInstallment(params) {
  const { principalCents: P, months: n } = params;
  const displayMonthlyCents = roundHalfUpDivInteger(P, n);
  const periods = [];
  let priorPrincipalSum = 0;
  for (let i = 0; i < n - 1; i += 1) {
    const paymentCents = displayMonthlyCents;
    const balanceCents = P - priorPrincipalSum - paymentCents;
    periods.push(makePeriod(i + 1, paymentCents, 0, paymentCents, balanceCents));
    priorPrincipalSum += paymentCents;
  }
  const lastPrincipalCents = P - priorPrincipalSum;
  periods.push(makePeriod(n, lastPrincipalCents, 0, lastPrincipalCents, 0));
  return finalizeSchedule(params, displayMonthlyCents, periods);
}

// 路径一：等额本息。参数独立归一化，月利率在本路径内由年化利率除以十二得到。
export function calculateEqualInstallment(input) {
  const params = normalizeLoanInput(input);
  const { principalCents: P, months: n, monthlyRate: r } = params;

  if (r.isZero) return buildZeroRateInstallment(params);

  const highPaymentCents = annuityPaymentCentsHigh(P, r, n);
  const displayMonthlyCents = highPaymentCents.roundToInt();
  if (displayMonthlyCents <= 0) {
    throw new LoanCalcError('PAYMENT_NOT_POSITIVE', '计算出的月供小于 1 分，本金或利率超出可计算范围');
  }

  // 展示规则：客户看到的月供保留两位小数；展示值与高精度计算值不一致时，
  // 合同总额以展示月供乘以期数为准，保证客户合同、展示页面与账目总额一致。
  const contractTotalCents = displayMonthlyCents * n;

  const periods = [];
  let balanceCents = P;
  let priorPaymentSum = 0;

  for (let i = 0; i < n; i += 1) {
    const index = i + 1;
    const openingBalanceCents = balanceCents;

    if (index < n) {
      const interestCents = interestCentsOn(openingBalanceCents, r);
      const paymentCents = displayMonthlyCents;
      const principalCents = paymentCents - interestCents;
      if (principalCents <= 0) {
        throw new LoanCalcError('PRINCIPAL_PART_NOT_POSITIVE', `第 ${index} 期本金部分为 ${principalCents} 分，月供不足以覆盖利息`);
      }
      balanceCents = openingBalanceCents - principalCents;
      periods.push(makePeriod(index, paymentCents, interestCents, principalCents, balanceCents));
      priorPaymentSum += paymentCents;
    } else {
      // 最后一期不按公式单独计算：还款额 = 合同总额 - 前面各期还款之和（残差）。
      const residualPaymentCents = contractTotalCents - priorPaymentSum;
      const plugInterestCents = residualPaymentCents - openingBalanceCents;
      let paymentCents;
      let interestCents;
      const principalCents = openingBalanceCents;
      if (plugInterestCents >= 0) {
        // 常规情形：最后一期还清全部剩余本金，逐期四舍五入累积的误差由本期利息轧差吸收，
        // 期末余额归零，各期还款合计恰好等于展示月供乘以期数的合同总额。
        paymentCents = residualPaymentCents;
        interestCents = plugInterestCents;
      } else {
        // 极端小额或超长期组合下，月供的分位舍入使固定残差不足以覆盖剩余本金；
        // 最后一期改按实际剩余本金加当期利息结清，差额同样由尾期吸收，账目仍然恒等。
        interestCents = interestCentsOn(openingBalanceCents, r);
        paymentCents = principalCents + interestCents;
      }
      balanceCents = 0;
      periods.push(makePeriod(index, paymentCents, interestCents, principalCents, balanceCents));
      priorPaymentSum += paymentCents;
    }
  }

  return finalizeSchedule(params, displayMonthlyCents, periods);
}

// 路径二：等额本金。参数独立归一化，与等额本息路径不共享任何变量。
export function calculateEqualPrincipal(input) {
  const params = normalizeLoanInput(input);
  const { principalCents: P, months: n, monthlyRate: r } = params;

  // 每期固定还本额（分），四舍五入；最后一期的本金用总额减前期还本之和，吸收舍入残差。
  let fixedPrincipalCents = roundHalfUpDivInteger(P, n);
  // 小额本金配超长期限时，四舍五入后的每期还本可能让前 n-1 期合计超过本金；
  // 此时改用向下取整的每期还本，差额全部留给最后一期残差。
  if (fixedPrincipalCents * (n - 1) > P) {
    fixedPrincipalCents = Math.floor(P / n);
  }
  const periods = [];
  let balanceCents = P;
  let priorPrincipalSum = 0;

  for (let i = 0; i < n; i += 1) {
    const index = i + 1;
    const openingBalanceCents = balanceCents;

    if (index < n) {
      const principalCents = fixedPrincipalCents;
      if (principalCents > openingBalanceCents) {
        throw new LoanCalcError('PRINCIPAL_EXCEEDS_BALANCE', `第 ${index} 期还本 ${principalCents} 分超过剩余本金 ${openingBalanceCents} 分`);
      }
      const interestCents = interestCentsOn(openingBalanceCents, r); // r 为零时自然得到 0
      const paymentCents = principalCents + interestCents;
      balanceCents = openingBalanceCents - principalCents;
      periods.push(makePeriod(index, paymentCents, interestCents, principalCents, balanceCents));
      priorPrincipalSum += principalCents;
    } else {
      const principalCents = P - priorPrincipalSum;
      const interestCents = interestCentsOn(openingBalanceCents, r);
      const paymentCents = principalCents + interestCents;
      balanceCents = 0;
      periods.push(makePeriod(index, paymentCents, interestCents, principalCents, balanceCents));
    }
  }

  return finalizeSchedule(params, null, periods);
}

// 按合同的还款方式分发到对应路径；每次调用都重新归一化参数。
export function calculateLoan(contract) {
  const normalized = normalizeLoanInput(contract);
  if (normalized.method === METHOD.EQUAL_INSTALLMENT) return calculateEqualInstallment(contract);
  return calculateEqualPrincipal(contract);
}

function resolvePrepaymentAmount(prepayment) {
  if (prepayment?.amountCents !== undefined && prepayment.amountCents !== null) {
    if (!Number.isInteger(prepayment.amountCents) || prepayment.amountCents <= 0) {
      throw new LoanCalcError('INVALID_PREPAYMENT', 'prepayment.amountCents 必须是正整数（分）');
    }
    return prepayment.amountCents;
  }
  if (prepayment?.amountYuan !== undefined && prepayment.amountYuan !== null) {
    return yuanToCents(prepayment.amountYuan);
  }
  throw new LoanCalcError('INVALID_PREPAYMENT', '提前还款金额必须提供 amountCents 或 amountYuan');
}

// 提前还款后重新计算剩余期数的还款计划。
// 利率选择严格读取合同结构化字段 ratePolicy：original_rate 按原年化利率，
// repricing 按本次提前还款指定的新年化利率；合同正文里的文字不参与判定。
export function applyPrepayment(contract, prepayment) {
  if (!prepayment || typeof prepayment !== 'object') {
    throw new LoanCalcError('INVALID_PREPAYMENT', '提前还款参数必须是对象');
  }
  const normalizedContract = normalizeLoanInput(contract);
  const originalSchedule = calculateLoan(contract);

  const afterPeriod = prepayment.afterPeriod ?? 0;
  if (!Number.isInteger(afterPeriod) || afterPeriod < 0 || afterPeriod >= normalizedContract.months) {
    throw new LoanCalcError('INVALID_PREPAYMENT', `afterPeriod 必须在 0 到 ${normalizedContract.months - 1} 之间`);
  }

  const balanceBeforePrepayCents = afterPeriod === 0
    ? normalizedContract.principalCents
    : originalSchedule.periods[afterPeriod - 1].balanceCents;
  const prepaymentCents = resolvePrepaymentAmount(prepayment);

  // 提前还款金额达到剩余本金：合同在该期结束后结清。
  if (prepaymentCents >= balanceBeforePrepayCents) {
    return {
      kind: 'settled',
      afterPeriod,
      settlementCents: balanceBeforePrepayCents,
      prepaymentCents,
      balanceBeforePrepayCents,
      ratePolicy: normalizedContract.ratePolicy,
      originalSchedule,
    };
  }

  const remainingPrincipalCents = balanceBeforePrepayCents - prepaymentCents;
  const remainingMonths = normalizedContract.months - afterPeriod;

  let annualRate = normalizedContract.annualRateText;
  let ratePolicy = normalizedContract.ratePolicy;
  if (ratePolicy === RATE_POLICY.REPRICING) {
    const newRate = prepayment.newAnnualRate ?? contract.repricedAnnualRate;
    if (newRate === undefined || newRate === null || newRate === '') {
      throw new LoanCalcError('MISSING_REPRICED_RATE', '合同约定重新定价时，必须在 prepayment.newAnnualRate 或 contract.repricedAnnualRate 提供新年化利率');
    }
    const newFixed = Fixed.fromDecimal(newRate);
    if (newFixed.scaled < 0n) throw new LoanCalcError('INVALID_RATE', '重新定价的年化利率不能为负数');
    annualRate = newFixed.toString();
  }

  // 重新计算使用全新的参数对象，不修改原合同与原计划。
  const nextSchedule = calculateLoan({
    method: normalizedContract.method,
    id: contract.id ?? null,
    principalCents: remainingPrincipalCents,
    annualRate,
    months: remainingMonths,
    ratePolicy,
  });

  return {
    kind: 'schedule',
    afterPeriod,
    startPeriod: afterPeriod + 1,
    ratePolicy,
    annualRateUsed: annualRate,
    monthlyRateUsed: nextSchedule.monthlyRate,
    prepaymentCents,
    balanceBeforePrepayCents,
    remainingPrincipalCents,
    remainingMonths,
    schedule: nextSchedule,
    originalSchedule,
  };
}

// 合同表：服务端计算完成后把合同与还款计划写入表中。这里用内存 Map 表示合同表，
// 生产环境替换为数据库表即可；写入前强制对账，对账失败不允许落表。
export function createContractTable({ now = () => new Date().toISOString() } = {}) {
  const rows = new Map();
  let sequence = 0;

  return {
    insert(contract) {
      const schedule = calculateLoan(contract);
      const verification = verifySchedule(schedule);
      if (!verification.ok) {
        throw new LoanCalcError('SCHEDULE_MISMATCH', `合同落表前对账失败：${verification.errors.join('；')}`);
      }
      sequence += 1;
      const id = contract.id ?? `LOAN-${String(sequence).padStart(6, '0')}`;
      if (rows.has(id)) throw new LoanCalcError('CONTRACT_DUPLICATE', `合同 id 已存在: ${id}`);
      const record = {
        id,
        method: schedule.method,
        principalCents: schedule.principalCents,
        annualRate: schedule.annualRate,
        months: schedule.months,
        ratePolicy: schedule.ratePolicy,
        monthlyPaymentCents: schedule.monthlyPaymentCents,
        totalPaymentCents: schedule.totalPaymentCents,
        totalInterestCents: schedule.totalInterestCents,
        schedule,
        createdAt: now(),
      };
      rows.set(id, record);
      return record;
    },
    get(id) {
      const record = rows.get(id);
      if (!record) throw new LoanCalcError('CONTRACT_NOT_FOUND', `合同不存在: ${String(id)}`);
      return record;
    },
    has(id) {
      return rows.has(id);
    },
    list() {
      return [...rows.values()];
    },
    get size() {
      return rows.size;
    },
  };
}
