
// 发票金额识别与报销确认：关键词定位、回退留痕、混淆字符纠错、
// 总额校验、量级区间、复核阈值、人工确认留痕、批量序号、抽查滞后

// 关键词表：要覆盖各类票种，漏一个就会退回按固定位置裁
export const AMOUNT_KEYWORDS = [
  '价税合计', '合计金额', '价税合计（小写）', '金额合计',
  '合计', '总金额', '金额', '报销金额',
];

// 低分辨率扫描件上容易互换的相似数字，按双向关系建表
const CONFUSABLE = {
  8: ['3', '0'], 3: ['8'],
  5: ['6'], 6: ['5'],
  0: ['8'],
};

function parseAmount(text) {
  const m = /[¥￥$]?\s*([0-9][0-9,]*(?:\.\d+)?)/.exec(String(text ?? ''));
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

// 按内容找区域：先找关键词，再取其右侧（同行）或下方（最近一行）的数值。
// 找不到关键词才回退到固定位置，回退路径必须显式写日志，否则排查看不出走了哪条路
export function locateField(blocks, { keywords = AMOUNT_KEYWORDS, fallbackRegion = null } = {}) {
  const log = [];
  const ordered = [...blocks].sort((a, b) => a.y - b.y || a.x - b.x);
  for (const kw of keywords) {
    const hit = ordered.find((b) => String(b.text ?? '').includes(kw));
    if (!hit) continue;
    const right = ordered.find((b) =>
      b !== hit && Math.abs(b.y - hit.y) <= hit.height && b.x > hit.x);
    if (right) {
      const value = parseAmount(right.text);
      if (value !== null) {
        log.push({ path: 'keyword', keyword: kw, direction: 'right' });
        return { found: true, value, keyword: kw, direction: 'right', log };
      }
    }
    const below = ordered
      .filter((b) => b !== hit && b.y > hit.y)
      .sort((a, b) => a.y - b.y || a.x - b.x)[0];
    if (below) {
      const value = parseAmount(below.text);
      if (value !== null) {
        log.push({ path: 'keyword', keyword: kw, direction: 'below' });
        return { found: true, value, keyword: kw, direction: 'below', log };
      }
    }
  }
  log.push({ path: 'position_fallback', reason: 'no_keyword_matched', region: fallbackRegion });
  return { found: false, fallback: true, region: fallbackRegion, log };
}

// 相似字符纠错：单字符识别不可靠，把每个位置可互换的数字都展开成候选
export function confusableCandidates(rawText) {
  const digits = String(rawText ?? '').replace(/[^0-9.]/g, '').split('');
  const out = [];
  for (let i = 0; i < digits.length; i++) {
    for (const alt of CONFUSABLE[digits[i]] ?? []) {
      const next = digits.slice();
      next[i] = alt;
      const text = next.join('');
      const value = Number(text);
      if (Number.isFinite(value)) out.push({ value, at: i, from: digits[i], to: alt });
    }
  }
  // 越靠左的位权重越高，优先改低位
  return out.sort((a, b) => b.at - a.at);
}

// 后处理约束一：总额减各项之和为零（必要条件，允许浮点误差）
export function checkTotals(total, items, { tolerance = 0.01 } = {}) {
  const sum = items.reduce((a, b) => a + b, 0);
  const diff = Math.abs(total - sum);
  return { ok: diff <= tolerance, diff: Number(diff.toFixed(2)), sum };
}

// 约束不满足就重识金额行：在混淆候选里找让总额成立的那个，找不到转人工
export function reRecognizeAmount(rawText, items, { tolerance = 0.01 } = {}) {
  const original = parseAmount(rawText);
  for (const c of confusableCandidates(rawText)) {
    if (checkTotals(c.value, items, { tolerance }).ok) {
      return { corrected: true, value: c.value, original, change: c };
    }
  }
  return { corrected: false, value: original, reason: 'no_candidate_balances' };
}

// 后处理约束二：金额量级要落在业务常见区间内，超出区间人工复核
export function inRange(amount, { min = 0, max = Infinity } = {}) {
  return { ok: amount >= min && amount <= max, amount, range: { min, max } };
}

// 复核阈值按代价选：漏检代价 missCost、复核成本 reviewCost、
// 差错容忍度给出代价比值，预计漏检损失高于复核成本才值得拦下
export function reviewThreshold({ reviewCost, missCost, tolerance = 1 }) {
  if (!(missCost > 0)) return { ratio: 1, note: 'miss_cost_invalid' };
  const ratio = reviewCost / missCost;
  return {
    ratio,
    shouldReview(errorProb) {
      return errorProb * missCost * tolerance > reviewCost;
    },
  };
}

// 反例：只在月末抽查。错单在抽查前已经付出去，滞后以天计
export function auditLag(payDate, reviewDate) {
  const days = Math.round((new Date(reviewDate) - new Date(payDate)) / 86400000);
  return { days, caughtAfterPay: days > 0 };
}

// 抽查覆盖率：只抽一部分单据，剩下的错单永远进不了复核视野
export function samplingCoverage(sampled, total) {
  if (!(total > 0)) return { ratio: 0, missed: 0 };
  const ratio = sampled / total;
  return { ratio, missed: total - sampled };
}

// 提交前人工确认：同屏显示原图和识别值，并留痕记录人工有没有改过
export function buildConfirmation({ imageId, recognized, confirmed, reviewer }) {
  const edited = confirmed !== recognized;
  return {
    imageId, recognized, confirmed, reviewer,
    edited,
    // 改过的单据就是重训样本
    retrainSample: edited,
    at: new Date().toISOString(),
  };
}

// 改过的比例是识别质量的真实指标，超过阈值说明模型需要重训
export function editRate(records, { retrainThreshold = 0.05 } = {}) {
  if (!records.length) return { rate: 0, edited: 0, total: 0, retrain: false };
  const edited = records.filter((r) => r.edited).length;
  const rate = edited / records.length;
  return { rate, edited, total: records.length, retrain: rate > retrainThreshold };
}

// 批量并发回填必须带上传时定死的原始序号，按完成时间回填就会对错行
export function orderBySeq(results) {
  const present = new Set(results.map((r) => r.seq));
  const missing = [];
  const maxSeq = results.reduce((m, r) => Math.max(m, r.seq), -1);
  for (let i = 0; i <= maxSeq; i++) if (!present.has(i)) missing.push(i);
  return { ordered: [...results].sort((a, b) => a.seq - b.seq), missing };
}
