// 蒸馏实验的仿真世界：确定性生成「大模型五次采样」的问答数据，
// 并提供一个参数量只有教师约二十分之一的小型学生模型（单层 MLP）与确定性训练。
// 全文件不用 Math.random / Date：同一种子跑两次，权重更新与预测逐位一致。
import { createHash } from 'node:crypto';
import { softmax, consensusAnswer } from './distill.mjs';

// ---------- 确定性随机数（mulberry32） ----------
export function createRng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (n) => Math.floor(next() * n),
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    gaussian: () => {
      let u = 0;
      let v = 0;
      while (u === 0) u = next();
      while (v === 0) v = next();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    },
  };
}

// FNV-1a 字符串哈希，用于把中文题干的字 bigram 映射到固定维度特征桶
export function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// ---------- 问答概念与题面 ----------
// K 个答案概念（模拟「选概率最高的那个词」的候选词表），每个主题的正确答案是一个固定概念。
export const CONCEPTS = [
  '瑞利散射（天空散射蓝光）',
  '海陆热力性质差异',
  '铁与氧气水发生氧化反应',
  '光速远快于声速',
  '100 摄氏度',
  '约每秒 30 万千米',
  '皮肤',
  '一年',
  '保持 100 摄氏度不变',
  '吸收二氧化碳、释放氧气',
  '保持匀速直线运动',
  '金属外壳接地',
  '光在玻璃中更慢',
  '铁的导热性更好',
  '用肺呼吸',
  '热带雨林',
];
export const K = CONCEPTS.length;

// type 同时决定难度（教师 logit 余量）与题干长度结构。
// why-short 是「短而难」的反例类型：题干只有十几个字，教师余量小、五次采样容易分裂。
export const TOPICS = [
  { type: 'why-short', y: 0, rival: 1 },
  { type: 'why-short', y: 1, rival: 2 },
  { type: 'why-short', y: 2, rival: 4 },
  { type: 'why-short', y: 3, rival: 5 },
  { type: 'fact-short', y: 4, rival: 6 },
  { type: 'fact-short', y: 5, rival: 7 },
  { type: 'fact-short', y: 6, rival: 8 },
  { type: 'fact-short', y: 7, rival: 9 },
  { type: 'fact-long', y: 8, rival: 10 },
  { type: 'fact-long', y: 9, rival: 11 },
  { type: 'fact-long', y: 10, rival: 12 },
  { type: 'fact-long', y: 11, rival: 13 },
  { type: 'compare', y: 12, rival: 14 },
  { type: 'compare', y: 13, rival: 15 },
  { type: 'compare', y: 14, rival: 0 },
  { type: 'compare', y: 15, rival: 1 },
];

// 每个主题的题干变体：前两个用于蒸馏池/金集（训练措辞），后两个是验证/测试的 held-out 改写，
// 学生不能靠背原句得分，只能从关键词特征泛化——这样置信度与路由阈值才有标定意义。
const STEMS = [
  ['为什么晴朗的天空看起来是蓝色的？', '天空为什么是蓝的，而傍晚又偏红？', '晴天时天空呈现蓝色的原因是什么？', '大气层为什么把天空染成蓝色？'],
  ['为什么海边白天常吹向陆地的风？', '海边的风为什么白天从海上吹过来？', '海滨地区白天的风向有什么特点，成因是什么？', '为什么白天海边的风总是从海洋吹向陆地？'],
  ['铁制品为什么会生锈？', '铁为什么放久了会生成红褐色的锈？', '钢铁生锈背后发生了什么化学反应？', '铁在潮湿空气里为什么容易被腐蚀？'],
  ['为什么总是先看到闪电再听到雷声？', '雷雨时为什么闪电比雷声先到？', '雷雨天闪电和雷声到达的先后顺序说明了什么？', '我们为什么通常先看见闪电、后听见打雷？'],
  ['标准大气压下水的沸点是多少？', '在一个标准大气压下，水烧开时的温度是多少？', '常压条件下水沸腾的温度是多少摄氏度？', '标准大气压下把水烧到沸腾，水温是多少？'],
  ['光在真空中的传播速度约是多少？', '真空中光速大约是每秒多少千米？', '光在真空里一秒大约走多少公里？', '真空光速的常用数值是多少？'],
  ['人体最大的器官是哪一个？', '成年人身上面积最大的器官是什么？', '人体中重量和面积都最大的器官是哪个？', '我们身体表面覆盖的、最大的器官是什么？'],
  ['地球绕太阳公转一周需要多长时间？', '地球围绕太阳转一圈大约是多久？', '地球公转的周期是多长？', '地球绕太阳跑完一圈要花多少时间？'],
  ['在标准大气压下把水加热到沸腾，继续加热时水温会怎样？下列说法正确的是？', '常压下一壶水沸腾后仍持续大火加热，壶中水的温度如何变化？', '水沸腾以后继续吸热，温度会不会继续升高？', '标准大气压下沸水的温度在继续加热时怎么变？'],
  ['关于植物的光合作用，下列描述正确的是哪一项？', '绿色植物进行光合作用时，气体的进出情况是怎样的？', '光合作用过程中植物吸收和释放的气体分别是什么？', '植物靠光合作用制造养分时，需要什么、放出什么？'],
  ['根据牛顿第一定律，运动的物体不受外力时会怎样？', '一个在光滑水平面上运动的物体如果完全不受力，它会怎么运动？', '不受任何外力的运动物体会保持什么状态？', '牛顿第一定律描述的不受力物体的运动状态是什么？'],
  ['关于家庭电路的安全用电，下列做法正确的是？', '家里有金属外壳的大功率电器，外壳应该怎么处理才安全？', '使用带金属外壳的家用电器时，怎样做能防止触电？', '大功率金属外壳电器的安全接地要求是什么？'],
  ['光分别在水和玻璃中传播，在哪种介质里速度更慢？', '比较光在水中与玻璃中的传播速度，哪一个更小？', '光穿过水和穿过玻璃时，在哪种介质里走得更慢？', '水和玻璃相比，光在哪一种里面传播速度更低？'],
  ['冬天用手摸铁块比摸木块觉得更冷，主要原因是什么？', '同样室温下，为什么铁摸起来比木头凉得多？', '冬天铁器和木器温度相同，为什么手摸铁感觉更冷？', '摸铁比摸木头凉，是因为两者的什么物理性质不同？'],
  ['鲸生活在海里，它用什么器官呼吸？', '鲸鱼是哺乳动物，它在水中靠什么呼吸？', '鲸虽然生活在水中，却和鱼不一样，它用什么呼吸？', '海里的鲸是靠肺还是靠鳃呼吸？'],
  ['热带雨林和沙漠相比，哪个生态系统的生物多样性更高？', '热带雨林与沙漠相比，哪一个物种更丰富？', '热带雨林和荒漠两种生境，哪边的生物种类更多？', '物种丰富度更高的是热带雨林还是沙漠？'],
];

const CONTEXT_PAD = [
  '这是一道来自线上客服场景的常见问题，用户通常希望得到准确且简短的回答。',
  '请结合基础物理或生物常识判断，注意题干中的限定条件。',
  '该问题在历史工单中出现频率较高，回答需要避免想当然。',
  '题目描述的是日常生活中可以观察到的现象。',
];
const SHORT_PREFIX = ['请问，', '想请教一下，', ''];

export const TYPE_MIX = { 'fact-long': 0.28, 'fact-short': 0.24, 'why-short': 0.26, compare: 0.22 };
// logit 余量按 K=16 的词表标定：干扰概念先压到负基线，正确概念再加余量，
// 余量越大教师单次采样越确定；why-short 余量小、rival 强，五次采样容易分裂。
export const DISTRACTOR_BASE = -2.5;
export const TYPE_MARGIN = { 'fact-long': 5.0, 'fact-short': 4.0, 'why-short': 2.6, compare: 3.2 };
export const TYPE_RIVAL = { 'fact-long': 1.0, 'fact-short': 1.6, 'why-short': 2.4, compare: 2.0 };
export const TYPE_NOISE_SD = { 'fact-long': 0.24, 'fact-short': 0.26, 'why-short': 0.3, compare: 0.28 };

export const SAMPLES_PER_QUESTION = 5; // 同一问题大模型采样五次

function sampleType(rng) {
  const r = rng.next();
  let acc = 0;
  for (const [type, w] of Object.entries(TYPE_MIX)) {
    acc += w;
    if (r <= acc) return type;
  }
  return 'fact-long';
}

function makeStem(rng, topicIndex, type, heldOut = false) {
  const variants = STEMS[topicIndex];
  const pool = heldOut ? variants.slice(2) : variants.slice(0, 2);
  const base = rng.pick(pool);
  if (type === 'fact-long' && rng.next() < 0.8) {
    return `${rng.pick(CONTEXT_PAD)}${base}`;
  }
  if (type === 'why-short' || type === 'fact-short') {
    return `${rng.pick(SHORT_PREFIX)}${base}`;
  }
  return base;
}

function categorical(rng, probs) {
  const r = rng.next();
  let acc = 0;
  for (let i = 0; i < probs.length; i += 1) {
    acc += probs[i];
    if (r <= acc) return i;
  }
  return probs.length - 1;
}

// 生成一批问题：含真值 y、教师 logits 与五次采样答案
export function generateQuestions(rng, n, { samples = SAMPLES_PER_QUESTION, heldOutStems = false } = {}) {
  const byType = {};
  for (const t of TOPICS) (byType[t.type] ??= []).push(TOPICS.indexOf(t));
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const type = sampleType(rng);
    const topicIndex = rng.pick(byType[type]);
    const topic = TOPICS[topicIndex];
    const stem = makeStem(rng, topicIndex, type, heldOutStems);
    const logits = CONCEPTS.map(() => DISTRACTOR_BASE + rng.gaussian() * TYPE_NOISE_SD[type]);
    logits[topic.y] += TYPE_MARGIN[type];
    logits[topic.rival] += TYPE_RIVAL[type];
    const teacherProbs = softmax(logits, 1);
    const draws = Array.from({ length: samples }, () => categorical(rng, teacherProbs));
    out.push({
      id: `q${i}`,
      type,
      stem,
      length: [...stem].length,
      y: topic.y,
      logits,
      samples: draws,
      teacherProbs,
    });
  }
  return out;
}

// 完整世界：蒸馏候选池、验证集、 held-out 测试集、人工标注小金集
export function generateWorld(seed, sizes = { pool: 900, val: 240, test: 240, gold: 120 }) {
  const rng = createRng(seed);
  const pool = generateQuestions(rng, sizes.pool);
  const val = generateQuestions(rng, sizes.val, { heldOutStems: true });
  const test = generateQuestions(rng, sizes.test, { heldOutStems: true });
  const goldQuestions = generateQuestions(rng, sizes.gold);
  // 人工标注：准但少；保留约 1.5% 的标注笔误，代表真实人工噪声
  const gold = goldQuestions.map((q) => {
    const human = rng.next() < 0.015 ? rng.int(K) : q.y;
    return { samples: q.samples, gold: human, trueY: q.y, q };
  });
  return { seed, sizes, pool, val, test, gold };
}

// ---------- 学生模型：字 bigram 哈希特征 + 单隐层 MLP（容量约为教师的 1/20） ----------
// 固定词表特征：模拟小模型的分词/词嵌入对中文关键词的编码。
// 同一主题的不同改写都包含这些判别词，学生靠它在 held-out 改写上泛化，而不是背原句。
export const KEYWORDS = [
  '天空', '蓝', '海', '风', '白天', '铁', '钢', '锈', '氧化', '腐蚀',
  '闪电', '雷', '沸点', '沸腾', '烧开', '摄氏度', '真空', '光速', '传播速度', '速度',
  '器官', '人体', '身体', '地球', '公转', '太阳', '继续加热', '继续吸热', '温度',
  '光合作用', '植物', '二氧化碳', '氧气', '牛顿', '定律', '不受力', '外力',
  '电路', '外壳', '接地', '触电', '玻璃', '水', '木', '摸', '导热',
  '鲸', '呼吸', '肺', '鳃', '雨林', '沙漠', '荒漠', '物种', '多样性',
];
export const HASH_DIM = 24;
export const TYPE_ORDER = ['fact-long', 'fact-short', 'why-short', 'compare'];
export const LEX_DIM = KEYWORDS.length;
export const FEATURE_DIM = LEX_DIM + HASH_DIM + TYPE_ORDER.length;
export const STUDENT_HIDDEN = 16;

export function featurize(stem, type, { lex = true } = {}) {
  const text = String(stem);
  // 词表命中（0/1）：关键词在题干中出现即为 1
  const lexVec = lex ? KEYWORDS.map((kw) => (text.includes(kw) ? 1 : 0)) : [];
  // 字 bigram 哈希块：补充词表外的字面信号
  const chars = [...text];
  const counts = new Array(HASH_DIM).fill(0);
  for (let i = 0; i < chars.length - 1; i += 1) {
    const bucket = fnv1a(chars[i] + chars[i + 1]) % HASH_DIM;
    counts[bucket] += 1;
  }
  const bigrams = Math.max(1, chars.length - 1);
  const hash = counts.map((c) => Math.sqrt(c / bigrams));
  const typeVec = new Array(TYPE_ORDER.length).fill(0);
  const ti = TYPE_ORDER.indexOf(type);
  if (ti >= 0) typeVec[ti] = 1;
  return lexVec.concat(hash, typeVec);
}

// 容量受限的线性学生（softmax 回归）：没有词表特征时，它只能靠字 bigram 哈希泛化，
// 用来标定温度——容量越有限，教师软标签里的不确定性信息越值钱。
export function createLinearStudent({ seed = 1, d = FEATURE_DIM, k = K } = {}) {
  const rng = createRng(seed);
  const scale = Math.sqrt(2 / d);
  return {
    linear: true,
    d, k,
    W: randMatrix(rng, k, d, scale), // W[c][i]
    b: new Array(k).fill(0),
    params: k * d + k,
  };
}

export function forwardLinear(model, x) {
  const logits = new Array(model.k);
  for (let c = 0; c < model.k; c += 1) {
    let s = model.b[c];
    const wc = model.W[c];
    for (let i = 0; i < model.d; i += 1) s += wc[i] * x[i];
    logits[c] = s;
  }
  return { logits, probs: softmax(logits, 1) };
}

// 线性学生的确定性 Adam 蒸馏训练（梯度口径与 MLP 训练一致）
export function trainLinearStudent(model, data, { epochs = 200, lr = 0.02, objective = 'soft', temperature = 3 } = {}) {
  const n = data.length;
  const B1 = 0.9;
  const B2 = 0.999;
  const EPS = 1e-8;
  const mW = model.W.map((row) => new Array(row.length).fill(0));
  const vW = model.W.map((row) => new Array(row.length).fill(0));
  const mb = new Array(model.k).fill(0);
  const vb = new Array(model.k).fill(0);
  for (let ep = 0; ep < epochs; ep += 1) {
    const gW = model.W.map((row) => new Array(row.length).fill(0));
    const gb = new Array(model.k).fill(0);
    for (const sample of data) {
      const { x, y, teacherLogits } = sample;
      const { logits } = forwardLinear(model, x);
      const gz = new Array(model.k).fill(0);
      if (objective === 'hard' || objective === 'distill') {
        const p = softmax(logits, 1);
        for (let c = 0; c < model.k; c += 1) gz[c] += p[c] - (c === y ? 1 : 0);
      }
      if (objective === 'soft' || objective === 'distill') {
        const ps = softmax(logits, temperature);
        const pt = softmax(teacherLogits, temperature);
        for (let c = 0; c < model.k; c += 1) gz[c] += temperature * (ps[c] - pt[c]);
      }
      for (let c = 0; c < model.k; c += 1) {
        gb[c] += gz[c];
        const gwc = gW[c];
        for (let i = 0; i < model.d; i += 1) gwc[i] += gz[c] * x[i];
      }
    }
    const t = ep + 1;
    for (let c = 0; c < model.k; c += 1) {
      const g = gb[c] / n;
      mb[c] = B1 * mb[c] + (1 - B1) * g;
      vb[c] = B2 * vb[c] + (1 - B2) * g * g;
      model.b[c] -= (lr * (mb[c] / (1 - B1 ** t))) / (Math.sqrt(vb[c] / (1 - B2 ** t)) + EPS);
      const wc = model.W[c];
      const gwc = gW[c];
      const mwc = mW[c];
      const vwc = vW[c];
      for (let i = 0; i < model.d; i += 1) {
        const gi = gwc[i] / n;
        mwc[i] = B1 * mwc[i] + (1 - B1) * gi;
        vwc[i] = B2 * vwc[i] + (1 - B2) * gi * gi;
        wc[i] -= (lr * (mwc[i] / (1 - B1 ** t))) / (Math.sqrt(vwc[i] / (1 - B2 ** t)) + EPS);
      }
    }
  }
  return model;
}

function randMatrix(rng, rows, cols, scale) {
  return Array.from({ length: rows }, () => Array.from({ length: cols }, () => (rng.next() * 2 - 1) * scale));
}

export function createStudent({ seed = 1, d = FEATURE_DIM, k = K, h = STUDENT_HIDDEN } = {}) {
  const rng = createRng(seed);
  // Xavier 风格初始化，尺度随输入维收缩
  const w1Scale = Math.sqrt(2 / d);
  const w2Scale = Math.sqrt(2 / h);
  return {
    d, k, h,
    W1: randMatrix(rng, h, d, w1Scale), // W1[j][i]
    b1: new Array(h).fill(0),
    W2: randMatrix(rng, k, h, w2Scale), // W2[c][j]
    b2: new Array(k).fill(0),
    params: h * d + h + k * h + k,
  };
}

export function forward(model, x) {
  const hidden = new Array(model.h);
  for (let j = 0; j < model.h; j += 1) {
    let s = model.b1[j];
    const wj = model.W1[j];
    for (let i = 0; i < model.d; i += 1) s += wj[i] * x[i];
    hidden[j] = s > 0 ? s : 0; // ReLU
  }
  const logits = new Array(model.k);
  for (let c = 0; c < model.k; c += 1) {
    let s = model.b2[c];
    const wc = model.W2[c];
    for (let j = 0; j < model.h; j += 1) s += wc[j] * hidden[j];
    logits[c] = s;
  }
  return { hidden, logits, probs: softmax(logits, 1) };
}

export function predictProbs(model, x) {
  return (model.linear ? forwardLinear(model, x) : forward(model, x)).probs;
}

export function argmax(a) {
  let bi = 0;
  for (let i = 1; i < a.length; i += 1) if (a[i] > a[bi]) bi = i;
  return bi;
}

// 确定性全批量梯度下降。
// objective='hard'：对硬标签做交叉熵（直接学采样出的答案）。
// objective='soft'：温度 T 的蒸馏损失 T²·KL(softmax(z/T) || softmax(teacherLogits/T))，
//                  把教师分布里「两个答案都有可能」的不确定性教给学生。
export function trainStudent(model, data, {
  epochs = 140,
  lr = 0.03,
  objective = 'soft',
  temperature = 3,
  kdWeight = 1,
  optimizer = 'adam',
  temperatureScale = 'squared', // 'squared' = Hinton 的 T² KL；'none' = 裸 KL（梯度含 1/T）
} = {}) {
  const n = data.length;
  const lossHistory = [];
  // 确定性 Adam：一阶/二阶矩缓冲从零开始，不含任何随机数
  const B1 = 0.9;
  const B2 = 0.999;
  const EPS = 1e-8;
  const mW1 = model.W1.map((row) => new Array(row.length).fill(0));
  const vW1 = model.W1.map((row) => new Array(row.length).fill(0));
  const mb1 = new Array(model.h).fill(0);
  const vb1 = new Array(model.h).fill(0);
  const mW2 = model.W2.map((row) => new Array(row.length).fill(0));
  const vW2 = model.W2.map((row) => new Array(row.length).fill(0));
  const mb2 = new Array(model.k).fill(0);
  const vb2 = new Array(model.k).fill(0);
  const adamStep = (p, g, m, v, t) => {
    const m2 = B1 * m + (1 - B1) * g;
    const v2 = B2 * v + (1 - B2) * g * g;
    const mHat = m2 / (1 - B1 ** t);
    const vHat = v2 / (1 - B2 ** t);
    return { p: p - (lr * mHat) / (Math.sqrt(vHat) + EPS), m: m2, v: v2 };
  };
  for (let ep = 0; ep < epochs; ep += 1) {
    const gW1 = model.W1.map((row) => new Array(row.length).fill(0));
    const gb1 = new Array(model.h).fill(0);
    const gW2 = model.W2.map((row) => new Array(row.length).fill(0));
    const gb2 = new Array(model.k).fill(0);
    let lossSum = 0;
    for (const sample of data) {
      const { x, y, teacherLogits } = sample;
      const { hidden, logits } = forward(model, x);
      const gz = new Array(model.k).fill(0);
      // 硬标签交叉熵分量（'hard' 或 'distill' 时使用）
      if (objective === 'hard' || objective === 'distill') {
        const p = softmax(logits, 1);
        lossSum += -Math.log(Math.max(p[y], 1e-12));
        for (let c = 0; c < model.k; c += 1) gz[c] += p[c] - (c === y ? 1 : 0);
      }
      // 温度软标签 KL 分量（'soft' 为纯蒸馏，'distill' 为硬锚 + 软蒸馏的标准组合）
      if (objective === 'soft' || objective === 'distill') {
        const ps = softmax(logits, temperature);
        const pt = softmax(teacherLogits, temperature);
        const scale = temperatureScale === 'none' ? 1 / temperature : temperature;
        let kl = 0;
        for (let c = 0; c < model.k; c += 1) {
          kl += pt[c] * Math.log(Math.max(pt[c], 1e-12) / Math.max(ps[c], 1e-12));
          gz[c] += kdWeight * scale * (ps[c] - pt[c]);
        }
        lossSum += kdWeight * (temperatureScale === 'none' ? kl : temperature * temperature * kl);
      }
      // 输出层反传
      for (let c = 0; c < model.k; c += 1) {
        gb2[c] += gz[c];
        const wc = gW2[c];
        for (let j = 0; j < model.h; j += 1) wc[j] += gz[c] * hidden[j];
      }
      // 隐层反传（ReLU 遮罩）
      const gh = new Array(model.h).fill(0);
      for (let j = 0; j < model.h; j += 1) {
        if (hidden[j] <= 0) continue;
        let g = 0;
        for (let c = 0; c < model.k; c += 1) g += gz[c] * model.W2[c][j];
        gh[j] = g;
        gb1[j] += g;
        const wj = gW1[j];
        for (let i = 0; i < model.d; i += 1) wj[i] += g * x[i];
      }
    }
    const inv = 1 / n;
    const t = ep + 1;
    // 先把梯度对样本取平均
    for (let j = 0; j < model.h; j += 1) {
      gb1[j] *= inv;
      for (let i = 0; i < model.d; i += 1) gW1[j][i] *= inv;
    }
    for (let c = 0; c < model.k; c += 1) {
      gb2[c] *= inv;
      for (let j = 0; j < model.h; j += 1) gW2[c][j] *= inv;
    }
    if (optimizer === 'sgd') {
      for (let j = 0; j < model.h; j += 1) {
        model.b1[j] -= lr * gb1[j];
        const wj = model.W1[j];
        const gwj = gW1[j];
        for (let i = 0; i < model.d; i += 1) wj[i] -= lr * gwj[i];
      }
      for (let c = 0; c < model.k; c += 1) {
        model.b2[c] -= lr * gb2[c];
        const wc = model.W2[c];
        const gwc = gW2[c];
        for (let j = 0; j < model.h; j += 1) wc[j] -= lr * gwc[j];
      }
    } else {
      for (let j = 0; j < model.h; j += 1) {
        const b1Step = adamStep(model.b1[j], gb1[j], mb1[j], vb1[j], t);
        model.b1[j] = b1Step.p;
        mb1[j] = b1Step.m;
        vb1[j] = b1Step.v;
        const wj = model.W1[j];
        const mwj = mW1[j];
        const vwj = vW1[j];
        const gwj = gW1[j];
        for (let i = 0; i < model.d; i += 1) {
          const step = adamStep(wj[i], gwj[i], mwj[i], vwj[i], t);
          wj[i] = step.p;
          mwj[i] = step.m;
          vwj[i] = step.v;
        }
      }
      for (let c = 0; c < model.k; c += 1) {
        const b2Step = adamStep(model.b2[c], gb2[c], mb2[c], vb2[c], t);
        model.b2[c] = b2Step.p;
        mb2[c] = b2Step.m;
        vb2[c] = b2Step.v;
        const wc = model.W2[c];
        const mwc = mW2[c];
        const vwc = vW2[c];
        const gwc = gW2[c];
        for (let j = 0; j < model.h; j += 1) {
          const step = adamStep(wc[j], gwc[j], mwc[j], vwc[j], t);
          wc[j] = step.p;
          mwc[j] = step.m;
          vwc[j] = step.v;
        }
      }
    }
    if (ep % 20 === 0 || ep === epochs - 1) lossHistory.push(Number((lossSum / n).toFixed(6)));
  }
  return { lossHistory, finalLoss: lossHistory[lossHistory.length - 1] ?? null };
}

// 评估学生：总体准确率、分类型准确率、平均置信度、逐条预测与置信度
export function evaluateStudent(model, questions) {
  const perType = {};
  const predictions = [];
  const confidences = [];
  let correct = 0;
  for (const q of questions) {
    const x = featurize(q.stem, q.type);
    const p = predictProbs(model, x);
    const pred = argmax(p);
    const conf = p[pred];
    const ok = pred === q.y;
    if (ok) correct += 1;
    predictions.push(pred);
    confidences.push(Number(conf.toFixed(6)));
    const t = perType[q.type] ?? { type: q.type, n: 0, correct: 0 };
    t.n += 1;
    if (ok) t.correct += 1;
    perType[q.type] = t;
  }
  for (const t of Object.values(perType)) t.acc = t.n ? t.correct / t.n : 0;
  return {
    n: questions.length,
    acc: questions.length ? correct / questions.length : 0,
    correct,
    perType: Object.values(perType).sort((a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type)),
    meanConfidence: confidences.length ? confidences.reduce((a, b) => a + b, 0) / confidences.length : 0,
    predictions,
    confidences,
  };
}

// 学生在「大模型共识答对」的问题上的条件准确率——复现题面里「大模型答对的，小模型只答对六成」
export function accOnTeacherCorrect(model, questions) {
  let n = 0;
  let correct = 0;
  const perType = {};
  for (const q of questions) {
    const teacherLabel = consensusAnswer(q.samples);
    if (teacherLabel !== q.y) continue; // 只看大模型答对的问题
    n += 1;
    const p = predictProbs(model, featurize(q.stem, q.type));
    const ok = argmax(p) === q.y;
    if (ok) correct += 1;
    const t = perType[q.type] ?? { type: q.type, n: 0, correct: 0 };
    t.n += 1;
    if (ok) t.correct += 1;
    perType[q.type] = t;
  }
  for (const t of Object.values(perType)) t.acc = t.n ? t.correct / t.n : 0;
  return { n, acc: n ? correct / n : 0, perType: Object.values(perType) };
}

// 路由评估：给定学生模型与策略，计算混合架构的准确率、升级率与平均成本
export function evaluateRouting(model, questions, decide) {
  let studentUsed = 0;
  let teacherUsed = 0;
  let correct = 0;
  let cost = 0;
  const perType = {};
  const decisions = [];
  for (const q of questions) {
    const p = predictProbs(model, featurize(q.stem, q.type));
    const pred = argmax(p);
    const conf = p[pred];
    const d = decide({ q, confidence: conf, studentPred: pred });
    const usedTeacher = d.route === 'teacher';
    if (usedTeacher) {
      teacherUsed += 1;
      cost += COST_TEACHER;
      // 升级后采用大模型五次采样的共识答案
      if (consensusAnswer(q.samples) === q.y) correct += 1;
    } else {
      studentUsed += 1;
      cost += COST_STUDENT;
      if (pred === q.y) correct += 1;
    }
    decisions.push({ id: q.id, type: q.type, route: d.route, confidence: Number(conf.toFixed(4)), reason: d.reason });
    const t = perType[q.type] ?? { type: q.type, n: 0, studentN: 0, escalated: 0, correct: 0 };
    t.n += 1;
    if (usedTeacher) t.escalated += 1; else t.studentN += 1;
    const gotCorrect = usedTeacher ? consensusAnswer(q.samples) === q.y : pred === q.y;
    if (gotCorrect) t.correct += 1;
    perType[q.type] = t;
  }
  for (const t of Object.values(perType)) {
    t.acc = t.n ? t.correct / t.n : 0;
    t.escalationRate = t.n ? t.escalated / t.n : 0;
  }
  const n = questions.length;
  return {
    n,
    hybridAcc: n ? correct / n : 0,
    escalationRate: n ? teacherUsed / n : 0,
    studentUsed,
    teacherUsed,
    avgCost: n ? cost / n : 0,
    totalCost: cost,
    teacherOnlyCost: n * COST_TEACHER,
    studentOnlyCost: n * COST_STUDENT,
    costVsTeacherOnly: cost / (n * COST_TEACHER),
    perType: Object.values(perType).sort((a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type)),
    decisions,
  };
}

export const COST_STUDENT = 1; // 小模型单次成本单位
export const COST_TEACHER = 5; // 大模型成本是小模型的五倍（成本降到五分之一）

// 稳定签名：对关键结果做规范化 JSON 后 sha256，用于两次蒸馏的逐位一致性核对
export function signatureOf(value) {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}
