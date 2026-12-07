// 召回事故的量化评估：同一份确定性语料上，
// 对比「修复实现」与两种事故变体，给出召回率、向量模长与余弦取值。
//
// 三种实现：
// - fixed        ：归一除以模长（平方和的平方根），相似度除以两个模长之积
// - normBugOnly  ：归一除以平方和，相似度仍除以两个模长之积
// - legacyDot    ：归一除以平方和，且把裸点积当余弦（线上加速常这么写，假设向量已是单位长度）
//
// 关键点：余弦对整体缩放不敏感，所以只改归一化时召回看起来不变；
// 归一化错误只有在「假设向量已单位化、用点积代替余弦」时才会暴露——
// 而这时裸点积没有上界，写入时的一次断言（模长为一、余弦在 [-1,1]）就能提前拦下。
//
// 语料无随机、可复现。运行：node vectorize/eval/evaluate.mjs
import { cosine, normalize, norm, tfFrom, tokensByWord } from '../src/vectorize.mjs';

// ---------- 事故实现（仅用于对照，不参与生产） ----------

// 归一化除以平方和，而不是平方和的平方根。
export function legacyNormalize(vec) {
  const squareSum = Object.values(vec).reduce((a, x) => a + x * x, 0);
  if (!squareSum) return Object.fromEntries(Object.keys(vec).map((k) => [k, 0]));
  return Object.fromEntries(Object.entries(vec).map(([k, x]) => [k, x / squareSum]));
}

// 裸点积当余弦：没有除以模长之积，值没有上界。
export function legacyDot(a, b) {
  let sum = 0;
  for (const k in a) sum += a[k] * (b[k] ?? 0);
  return sum;
}

// ---------- 确定性语料 ----------

// 业务词典：同义词收敛到规范词，按词切才可能把同义词放到同一个 token 上。
export const LEXICON = {
  汽车: '汽车', 轿车: '汽车', 机动车: '汽车',
  维修: '维修', 保养: '维修', 修理: '维修',
  电脑: '电脑', 笔记本: '电脑', 计算机: '电脑',
  故障: '故障', 问题: '故障', 异常: '故障',
  电池: '电池', 续航: '电池', 充电: '电池',
  保险: '保险', 理赔: '保险', 保单: '保险',
  价格: '价格', 费用: '价格', 报价: '价格',
  门店: '门店', 网点: '门店', 服务点: '门店',
};

export const TOPICS = [
  { name: '汽车维修', words: ['汽车', '维修', '故障', '门店'] },
  { name: '电脑故障', words: ['电脑', '故障', '维修', '价格'] },
  { name: '电池续航', words: ['电池', '续航', '充电', '故障'] },
  { name: '保险理赔', words: ['保险', '理赔', '价格', '门店'] },
  { name: '门店价格', words: ['门店', '价格', '保险', '汽车'] },
];

const uniq = (n) => Array.from({ length: n }, (_, i) => `u${i}`);

export const CORPUS_CONFIG = Object.freeze({
  perTopic: 10,       // 每主题相关文档数量
  relReps: 4,         // 每篇相关文档的词数（只含本主题词）
  longDocs: 3,        // 「所有主题都沾一点」的长文档数量
  longReps: 2,        // 长文档里每个主题词重复次数
  longFillers: 60,    // 长文档里互不相同的填充词数量
});

// 语料：
// - 相关文档：短，只含本主题词，目标是被正确召回；
// - 长文档：含所有主题词，再填入大量互不重复的词。词表越大，TF 向量的模长越小，
//   事故实现下被放大得越厉害；
// - 短无关文档：不共享任何 token。
export function buildCorpus(config = CORPUS_CONFIG) {
  const fillers = uniq(800);
  const relevant = [];
  for (const t of TOPICS) {
    for (let v = 0; v < config.perTopic; v++) {
      const words = [];
      for (let i = 0; i < config.relReps; i++) words.push(t.words[(v + i) % t.words.length]);
      relevant.push({ id: `${t.name}-${v}`, topic: t.name, text: words.join(' '), tokens: words.length });
    }
  }
  const long = [];
  const topicWords = [...new Set(TOPICS.flatMap((t) => t.words))];
  for (let i = 0; i < config.longDocs; i++) {
    const words = [];
    for (const w of topicWords) for (let k = 0; k < config.longReps; k++) words.push(w);
    for (let j = 0; j < config.longFillers; j++) words.push(fillers[(i * 37 + j) % fillers.length]);
    long.push({ id: `ALL-long-${i}`, topic: null, text: words.join(' '), tokens: words.length });
  }
  const short = [];
  for (let i = 0; i < 10; i++) {
    short.push({ id: `S${i}`, topic: null, text: `u${400 + i} u${401 + i} u${402 + i}`, tokens: 3 });
  }
  const docs = [...relevant, ...long, ...short];
  const queries = TOPICS.map((t) => ({
    q: t.words.slice(0, 2).join(' '),
    relevant: relevant.filter((d) => d.topic === t.name).map((d) => d.id),
  }));
  return { docs, queries, relevant, long };
}

// ---------- 三种实现 ----------

const MODES = {
  fixed: { normalize: normalize, score: (a, b) => cosine(a, b).value },
  normBugOnly: { normalize: legacyNormalize, score: (a, b) => cosine(a, b).value },
  legacyDot: { normalize: legacyNormalize, score: legacyDot },
};

function encoder(mode) {
  const m = MODES[mode];
  return (text) => m.normalize(tfFrom(tokensByWord(text, LEXICON)));
}

// 事故实现下，任意原始向量 v 归一化后得到 v / ‖v‖²，模长变成 1 / ‖v‖。
// 原始向量的模长相差两个数量级时，存库后的模长也相差两个数量级（方向反过来）。
export function normSpread(rawNorms = [0.01, 0.1, 1, 10, 100]) {
  const rows = rawNorms.map((n) => {
    const raw = { a: n }; // 单分量向量，模长就是 n
    return {
      rawNorm: n,
      fixedNorm: norm(normalize(raw)),
      buggyNorm: norm(legacyNormalize(raw)),
    };
  });
  const buggy = rows.map((r) => r.buggyNorm);
  return {
    rows,
    fixedRange: [Math.min(...rows.map((r) => r.fixedNorm)), Math.max(...rows.map((r) => r.fixedNorm))],
    buggyRange: [Math.min(...buggy), Math.max(...buggy)],
    buggyOrders: Math.round(Math.log10(Math.max(...buggy) / Math.min(...buggy)) * 100) / 100,
  };
}

// ---------- 指标 ----------

function rankingsFor(mode, docs, queries) {
  const enc = encoder(mode);
  const score = MODES[mode].score;
  const vectors = new Map(docs.map((d) => [d.id, enc(d.text)]));
  return queries.map(({ q }) => {
    const qv = enc(q);
    return docs
      .map((d) => ({ id: d.id, score: score(qv, vectors.get(d.id)) }))
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
      .map((x) => x.id);
  });
}

function recallAt(rankings, queries, k) {
  let sum = 0;
  for (let i = 0; i < queries.length; i++) {
    const top = new Set(rankings[i].slice(0, k));
    sum += queries[i].relevant.filter((id) => top.has(id)).length / queries[i].relevant.length;
  }
  return Math.round((sum / queries.length) * 10000) / 10000;
}

export function evaluate({ ks = [1, 3, 5, 10] } = {}) {
  const { docs, queries, long } = buildCorpus();
  const longIds = new Set(long.map((d) => d.id));

  const recall = {};
  const rankings = {};
  const norms = {};
  const maxScores = {};
  let overshoot = 0;

  for (const mode of Object.keys(MODES)) {
    rankings[mode] = rankingsFor(mode, docs, queries);
    recall[mode] = {};
    for (const k of ks) recall[mode][`k${k}`] = recallAt(rankings[mode], queries, k);

    const enc = encoder(mode);
    const vals = docs.map((d) => norm(enc(d.text)));
    norms[mode] = { min: Math.min(...vals), max: Math.max(...vals) };

    const score = MODES[mode].score;
    let max = -Infinity;
    for (const { q } of queries) {
      const qv = enc(q);
      for (const d of docs) {
        const s = score(qv, enc(d.text));
        if (s > max) max = s;
        if (s > 1 + 1e-6 || s < -1 - 1e-6) overshoot++;
      }
    }
    maxScores[mode] = max;
  }

  // “搜什么都是那几条”：每个查询前 5 名里长文档占比、被多少条不同文档占据。
  const topSummary = {};
  for (const mode of Object.keys(MODES)) {
    const rows = rankings[mode].map((r) => r.slice(0, 5));
    topSummary[mode] = {
      longShare: Math.round((rows.flat().filter((id) => longIds.has(id)).length / (rows.length * 5)) * 10000) / 100,
      distinctDocs: new Set(rows.flat()).size,
      rows,
    };
  }

  const drop = {};
  for (const k of ks) {
    const f = recall.fixed[`k${k}`];
    const b = recall.legacyDot[`k${k}`];
    drop[`k${k}`] = {
      relative: f ? Math.round((1 - b / f) * 10000) / 100 : 0,
      points: Math.round((f - b) * 10000) / 100,
    };
  }

  const normRatio = Math.round((norms.legacyDot.max / norms.fixed.max) * 100) / 100;
  // 事故实现的模长近似 1/‖tf‖：长文档词表越大，tf 越小，模长越大；
  // 短查询的模长最大，所以事故下查询的长度与文档长度完全不同量级。
  const queryNorms = {};
  for (const mode of Object.keys(MODES)) {
    const enc = encoder(mode);
    const vals = queries.map(({ q }) => norm(enc(q)));
    queryNorms[mode] = { min: Math.min(...vals), max: Math.max(...vals) };
  }
  const docNorm = norms.legacyDot.max;
  const queryNorm = queryNorms.legacyDot.max;
  const lengthMismatch = Math.round((queryNorm / docNorm) * 10000) / 100;
  return { recall, drop, norms, normRatio, queryNorms, lengthMismatch, normSpread: normSpread(), maxScores, overshoot, topSummary, rankings };
}

// ---------- 报告 ----------

const pct = (x) => `${(x * 100).toFixed(1)}%`;
const num = (x, d = 2) => Number(x).toFixed(d);

export function report(result = evaluate()) {
  const lines = [];
  lines.push('召回评估：修复实现 vs 事故实现（确定性语料，无随机）');
  lines.push('');
  lines.push('召回率（5 个主题查询、按主题判相关的宏平均）：');
  lines.push('  k     修复      归一化错   归一化错+点积');
  for (const k of Object.keys(result.recall.fixed)) {
    const key = k;
    lines.push(`  ${k.padEnd(5)} ${pct(result.recall.fixed[key]).padEnd(10)} ${pct(result.recall.normBugOnly[key]).padEnd(11)} ${pct(result.recall.legacyDot[key])}`);
  }
  lines.push('');
  lines.push(`前 10 相对掉幅：${num(result.drop.k10.relative)}%（${num(result.drop.k10.points)} 个百分点）`);
  lines.push('');
  lines.push('向量模长（修复应恒为 1）：');
  lines.push(`  修复（文档）  [${num(result.norms.fixed.min)}, ${num(result.norms.fixed.max)}]`);
  lines.push(`  修复（查询）  [${num(result.queryNorms.fixed.min)}, ${num(result.queryNorms.fixed.max)}]`);
  lines.push(`  归一化错+点积（文档） [${num(result.norms.legacyDot.min)}, ${num(result.norms.legacyDot.max)}]`);
  lines.push(`  归一化错+点积（查询） [${num(result.queryNorms.legacyDot.min)}, ${num(result.queryNorms.legacyDot.max)}]`);
  lines.push(`  事故下模长不是常数：词表越大（长文档）模长越大，查询的模长最小`);
  lines.push('');
  lines.push('归一化的量纲：取原始模长跨两个数量级的向量各一条；');
  lines.push('修复后全部为 1，事故后模长 = 1/‖v‖，同样跨两个数量级。');
  const spread = result.normSpread;
  for (const r of spread.rows) {
    lines.push(`  原始模长 ${num(r.rawNorm).padStart(5)} → 修复 ${num(r.fixedNorm)} / 事故 ${num(r.buggyNorm)}`);
  }
  lines.push(`  事故后模长跨 ${num(spread.buggyOrders)} 个数量级，修复后 ${num(Math.log10(spread.fixedRange[1] / spread.fixedRange[0]))} 个`);
  lines.push('');
  lines.push('相似度取值：余弦上界为 1；裸点积没有上界。');
  lines.push(`  修复最大分 ${num(result.maxScores.fixed)}，归一化错+点积最大分 ${num(result.maxScores.legacyDot)}`);
  lines.push(`  越出 [-1,1] 的相邻对：归一化错+点积 ${result.overshoot} 次（修复 0 次）；写入时断言可提前拦下`);
  lines.push('');
  lines.push('“搜什么都是那几条”：');
  for (const mode of Object.keys(result.topSummary)) {
    const s = result.topSummary[mode];
    lines.push(`  ${mode.padEnd(12)} 前 5 名中长文档占比 ${num(s.longShare)}%，不同文档数 ${s.distinctDocs}`);
  }
  lines.push('');
  lines.push('各查询前 5 名（归一化错+点积）：');
  for (let i = 0; i < result.topSummary.legacyDot.rows.length; i++) {
    lines.push(`  ${TOPICS[i].name}: ${result.topSummary.legacyDot.rows[i].join(', ')}`);
  }
  return lines.join('\n');
}

if (process.argv[1] && process.argv[1].endsWith('evaluate.mjs')) {
  console.log(report());
}
