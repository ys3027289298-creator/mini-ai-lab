
// 情感：极性打分、否定翻转、程度副词、多句聚合
// 事故复盘：投诉被判成满意是三处叠加——反讽没认出、否定作用域判窄、抽检只抽自己想看的
export function score(tokens, lexicon) {
  let total = 0;
  let negate = false;
  for (const t of tokens) {
    const w = String(t).toLowerCase();
    if (["not", "no", "never", "不", "没", "无"].includes(w)) { negate = !negate; continue; }
    const v = lexicon[w];
    if (v === undefined) continue;
    // 否定词翻转极性的方向，而不是把分数变成零
    total += negate ? -v : v;
    negate = false;
  }
  return total;
}

// 程度：前置的程度副词放大或缩小，幅度由词表定
export function applyIntensity(tokens, lexicon, intensity) {
  let out = 0;
  let factor = 1;
  for (const t of tokens) {
    const w = String(t).toLowerCase();
    if (intensity[w] !== undefined) { factor = intensity[w]; continue; }
    if (lexicon[w] !== undefined) { out += lexicon[w] * factor; factor = 1; }
  }
  return out;
}

// 判定：阈值要有正负两档，中间是中性，不给出强结论
export function label(total, { pos = 2, neg = -2 } = {}) {
  if (total >= pos) return "positive";
  if (total <= neg) return "negative";
  return "neutral";
}

// 聚合：一段话里的句子各自打分，按句数平均而不是求和
export function aggregate(scores) {
  if (!scores.length) return { mean: 0, label: "neutral" };
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
  return { mean, label: label(mean) };
}

const DEFAULT_NEGATORS = ["not", "no", "never", "不", "没", "无"];
// 短语边界：标点和转折连词切句，否定作用域不跨界
const DEFAULT_BOUNDARIES = ["，", "。", "！", "？", "；", ",", ".", "!", "?", ";", "但", "但是", "然而"];

// 切短语：边界词之内共享一个否定作用域
export function splitPhrases(tokens, boundaries = DEFAULT_BOUNDARIES) {
  const phrases = [[]];
  for (const t of tokens) {
    if (boundaries.includes(String(t).toLowerCase())) phrases.push([]);
    else phrases[phrases.length - 1].push(t);
  }
  return phrases.filter((p) => p.length);
}

// 否定作用域：否定词管到短语边界，边界内所有情感词都翻转，而不是只翻紧邻的下一个词
export function scoreScope(tokens, lexicon, { negators = DEFAULT_NEGATORS, boundaries = DEFAULT_BOUNDARIES } = {}) {
  let total = 0;
  for (const phrase of splitPhrases(tokens, boundaries)) {
    let negate = false;
    for (const t of phrase) {
      const w = String(t).toLowerCase();
      if (negators.includes(w)) { negate = true; continue; }
      const v = lexicon[w];
      if (v !== undefined) total += negate ? -v : v;
    }
  }
  return total;
}

// 反讽：字面正向、实际负向，逐词打分必错。patterns 是标注数据统计出的高频句式清单
export function isIronic(text, patterns) {
  const s = String(text);
  return patterns.some((p) => (p instanceof RegExp ? p.test(s) : s.includes(p)));
}

// 整句管线：否定按短语作用域 + 程度按词表缩放 + 反讽命中则整体极性取反
export function analyze(tokens, {
  lexicon,
  intensity = {},
  negators = DEFAULT_NEGATORS,
  boundaries = DEFAULT_BOUNDARIES,
  ironyPatterns = [],
  text = "",
} = {}) {
  let total = 0;
  for (const phrase of splitPhrases(tokens, boundaries)) {
    let negate = false;
    let factor = 1;
    for (const t of phrase) {
      const w = String(t).toLowerCase();
      if (negators.includes(w)) { negate = true; continue; }
      if (intensity[w] !== undefined) { factor = intensity[w]; continue; }
      const v = lexicon[w];
      if (v === undefined) continue;
      let part = v * factor;
      if (negate) part = -part;
      total += part;
      factor = 1;
    }
  }
  const ironic = isIronic(text, ironyPatterns);
  return { score: ironic ? -total : total, ironic };
}

// 程度分流：非常不满意是紧急工单（前端置顶），有点不满意只走普通回访
export function priority(s, { urgent = -4, normal = -1 } = {}) {
  if (s <= urgent) return "urgent";
  if (s <= normal) return "normal";
  return "none";
}

// 情绪曲线：逐轮打分而不是只看最后一句——最后一句可能是"谢谢"，前面十分钟全在抱怨
export function curve(turns, scorer) {
  return turns.map(({ t, tokens }) => ({ t, score: scorer(tokens) }));
}

// 处理依据取最低点，并保留时间点，客服才知道从哪一轮开始看
export function lowestPoint(points) {
  if (!points.length) return null;
  return points.reduce((min, p) => (p.score < min.score ? p : min), points[0]);
}

// 领域差异：同一句在不同品类极性不同。品类词表优先，全局词表只作兜底
// 兜底时中性带放宽（阈值更宽松）：拿不准就判中性，宁可漏极性也不要误判
export function classifyDomain(tokens, domain, lexicons, {
  strict = { pos: 2, neg: -2 },
  loose = { pos: 3, neg: -3 },
} = {}) {
  const own = lexicons[domain];
  const fallback = !own;
  const lex = own ?? lexicons.global ?? {};
  const s = scoreScope(tokens, lex);
  return { score: s, label: label(s, fallback ? loose : strict), source: fallback ? "global" : domain };
}

// 整体准确率会掩盖少数派：分品类分极性看，负向召回才是投诉场景的命门
export function recallByCategory(items) {
  const cats = {};
  for (const { category, actual, predicted } of items) {
    const c = (cats[category] ??= { n: 0, correct: 0, negTotal: 0, negHit: 0 });
    c.n++;
    if (actual === predicted) c.correct++;
    if (actual === "negative") {
      c.negTotal++;
      if (predicted === "negative") c.negHit++;
    }
  }
  return Object.fromEntries(Object.entries(cats).map(([k, c]) => [k, {
    accuracy: c.correct / c.n,
    negativeRecall: c.negTotal ? c.negHit / c.negTotal : null,
    n: c.n,
  }]));
}

// 复核路由：判负向才进队列、正向直接关闭，误判成正向的工单就永远没人看
// 所以正向也要抽，抽样比例跟着错误率走（错多少抽多少）；弱品类准确率低于阈值直接全量
export function reviewRoute({ label: lab, category }, accuracyByCategory, {
  fullReviewBelow = 0.8,
  rng = Math.random,
} = {}) {
  const acc = accuracyByCategory[category];
  if (acc !== undefined && acc < fullReviewBelow) return "review";
  if (lab === "negative") return "review";
  return rng() < 1 - (acc ?? 1) ? "review" : "close";
}

// 规则 vs 模型：规则可解释但词表要人管，模型省事但出错说不清为什么
// 不靠感觉选，准确率和可维护性各算一次，按权重挑一条
export function chooseApproach(approaches, weights = { accuracy: 0.5, maintainability: 0.5 }) {
  const ranked = approaches
    .map((a) => ({
      name: a.name,
      total: a.accuracy * weights.accuracy + a.maintainability * weights.maintainability,
    }))
    .sort((a, b) => b.total - a.total);
  return { pick: ranked[0].name, ranked };
}
