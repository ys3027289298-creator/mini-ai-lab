
// 评测集：划分、去重、泄漏检测、难度分层
export function split(items, { ratio = 0.8, seed = 1 } = {}) {
  // 确定性划分：同一个 seed 每次切出同一批
  let h = seed;
  const keyed = items.map((x) => {
    h = (h * 1103515245 + 12345) >>> 0;
    return { x, k: h % 1000 };
  }).sort((a, b) => a.k - b.k);
  const cut = Math.floor(items.length * ratio);
  return { train: keyed.slice(0, cut).map((e) => e.x), test: keyed.slice(cut).map((e) => e.x) };
}

// 去重：归一化后比较，空白和标点不算差异
export function normalize(text) {
  return String(text ?? '').toLowerCase().replace(/[\s\p{P}]+/gu, '');
}

export function dedupe(items, keyOf = (x) => x.q) {
  const seen = new Set();
  const kept = [];
  const dropped = [];
  for (const it of items) {
    const k = normalize(keyOf(it));
    if (seen.has(k)) { dropped.push(it); continue; }
    seen.add(k);
    kept.push(it);
  }
  return { kept, dropped };
}

// 泄漏：测试集的问题在训练集里出现过就是泄漏
export function leaked(train, test, keyOf = (x) => x.q) {
  const set = new Set(train.map((x) => normalize(keyOf(x))));
  return test.filter((x) => set.has(normalize(keyOf(x))));
}

// 分层：按难度分桶，统计每桶样本数，太少说明该层覆盖不足
export function stratify(items, keyOf = (x) => x.level) {
  const m = new Map();
  for (const it of items) {
    const k = keyOf(it);
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()].map(([level, n]) => ({ level, n })).sort((a, b) => a.level - b.level);
}

// ---------- 确定性随机：采样/构造结果只由 seed 决定 ----------
export function createRng(seed = 1) {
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
    // Fisher–Yates，返回新数组
    shuffle(arr) {
      const out = arr.slice();
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
      }
      return out;
    },
  };
}

// ---------- 泄漏检测（一）：归一化精确键 ----------
// normalize 已消掉大小写、空白和标点，逐字重复（含标点/空格变体）在这里命中。
export function exactLeaks(train, test, keyOf = (x) => x.q) {
  const set = new Set(train.map((x) => normalize(keyOf(x))));
  return test.filter((x) => set.has(normalize(keyOf(x))));
}

// ---------- 泄漏检测（二）：字符 n-gram 近邻，抓改写/增删的近重复 ----------
export function charNgrams(text, n = 3) {
  const s = normalize(text);
  const set = new Set();
  if (s.length < n) {
    if (s.length) set.add(s);
    return set;
  }
  for (let i = 0; i + n <= s.length; i++) set.add(s.slice(i, i + n));
  return set;
}

export function jaccard(a, b) {
  if (!(a instanceof Set) || !(b instanceof Set)) return 0;
  if (a.size === 0 && b.size === 0) return 1;
  let inter = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const x of small) if (large.has(x)) inter++;
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

// Dice 系数：2|A∩B| / (|A|+|B|)，对短文本的局部重叠比 Jaccard 更宽容，
// 适合「加两个字 / 改一两个字」的近重复泄漏。
export function dice(a, b) {
  if (!(a instanceof Set) || !(b instanceof Set)) return 0;
  if (a.size === 0 && b.size === 0) return 1;
  let inter = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const x of small) if (large.has(x)) inter++;
  const denom = a.size + b.size;
  return denom === 0 ? 0 : (2 * inter) / denom;
}

// 两段中文文本的相似度：归一化后按字符切二元组（bigram）算 Dice。
// 标定：同一模板换两个字的实体（“地球的直径…” vs “火星的直径…”）约 0.78；
// 只加两个字的近重复（“请问地球的直径…”）≥ 0.83。阈值 0.8 分开两者。
// 三元组 Jaccard 保留为更严格的复核信号（ngramJaccard）。
export function textSimilarity(a, b) {
  return dice(charNgrams(a, 2), charNgrams(b, 2));
}

export function ngramJaccard(a, b, n = 3) {
  return jaccard(charNgrams(a, n), charNgrams(b, n));
}

// 编辑距离相似度，短文本复核用：1 - 编辑距离 / 最长串长度
export function editSimilarity(a, b) {
  const x = String(a ?? '');
  const y = String(b ?? '');
  if (!x.length && !y.length) return 1;
  if (!x.length || !y.length) return 0;
  const dp = Array.from({ length: x.length + 1 }, (_, i) => [i, ...new Array(y.length).fill(0)]);
  for (let j = 0; j <= y.length; j++) dp[0][j] = j;
  for (let i = 1; i <= x.length; i++) {
    for (let j = 1; j <= y.length; j++) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return 1 - dp[x.length][y.length] / Math.max(x.length, y.length);
}

// 近重复配对扫描：test 每条问题与 train 全量比对，返回达标配对（按分数降序）。
// 默认字符二元组 Dice（短中文问句的近重复检测）；metric:'jaccard' 可换 n-gram Jaccard。
export function findNearLeaks(train, test, { threshold = 0.8, ngram = 2, metric = 'dice', keyOf = (x) => x.q } = {}) {
  const trainGrams = train.map((x) => charNgrams(keyOf(x), ngram));
  const pairs = [];
  test.forEach((t, ti) => {
    const tg = charNgrams(keyOf(t), ngram);
    trainGrams.forEach((tgTr, tri) => {
      const score = metric === 'jaccard' ? jaccard(tg, tgTr) : dice(tg, tgTr);
      if (score >= threshold) pairs.push({ testIndex: ti, trainIndex: tri, score: Number(score.toFixed(4)) });
    });
  });
  return pairs.sort((a, b) => b.score - a.score || a.testIndex - b.testIndex || a.trainIndex - b.trainIndex);
}

// 泄漏检测方式（两阶段，一个函数给结论）：
// 1) 归一化精确键命中 = 逐字泄漏；
// 2) 精确键不同但字符 3-gram Jaccard >= threshold = 近重复/改写泄漏，取每条 test 的最强匹配。
// 返回命中明细、泄漏率和剔除泄漏后的干净 test（保持原顺序）。
export function leakageDetection(train, test, { threshold = 0.8, ngram = 3, keyOf = (x) => x.q, idOf = (x, i) => x.id ?? i } = {}) {
  const trainByNorm = new Map();
  train.forEach((x, i) => {
    const k = normalize(keyOf(x));
    if (!trainByNorm.has(k)) trainByNorm.set(k, { index: i });
  });

  const exact = [];
  const exactIdx = new Set();
  test.forEach((x, i) => {
    const hit = trainByNorm.get(normalize(keyOf(x)));
    if (hit) {
      exactIdx.add(i);
      exact.push({ testId: idOf(x, i), trainId: idOf(train[hit.index], hit.index), score: 1, reason: 'exact' });
    }
  });

  const allPairs = findNearLeaks(train, test, { threshold, ngram, keyOf });
  const bestNear = new Map(); // testIndex -> pair
  for (const p of allPairs) {
    if (exactIdx.has(p.testIndex)) continue;
    const normSame = normalize(keyOf(test[p.testIndex])) === normalize(keyOf(train[p.trainIndex]));
    if (normSame) continue; // 归一化后相同归精确阶段
    const cur = bestNear.get(p.testIndex);
    if (!cur || p.score > cur.score) bestNear.set(p.testIndex, p);
  }
  const near = [...bestNear.entries()]
    .map(([ti, p]) => ({ testId: idOf(test[ti], ti), trainId: idOf(train[p.trainIndex], p.trainIndex), score: p.score, reason: 'near' }))
    .sort((a, b) => b.score - a.score || String(a.testId).localeCompare(String(b.testId)));

  const flaggedIdx = new Set([...exactIdx, ...bestNear.keys()]);
  const flagged = [...exact, ...near].sort((a, b) => String(a.testId).localeCompare(String(b.testId)));
  return {
    threshold,
    totalTest: test.length,
    exact,
    near,
    flagged,
    flaggedCount: flaggedIdx.size,
    leakRate: test.length ? flaggedIdx.size / test.length : 0,
    flaggedTestIds: [...flaggedIdx].map((i) => idOf(test[i], i)),
    clean: test.filter((_, i) => !flaggedIdx.has(i)),
  };
}

// ---------- 多轮评测构造：从线上会话里抽上下文依赖轮次 ----------
const COREF_CUES = [
  /他们|她们|它们|他|她|它/,
  /这个|那个|这些|那些|这家|那家|这位|那位|这里|那里/,
  /对方|人家/,
];
// 承接词开头的短追问（“那人口呢？”“然后面积呢？”）
const ELLIPSIS_CONNECTOR = /^(?:那|那么|然后|还有|另外|对了)/;
// 只有疑问词加语气词的碎片（“多少呢？”“几月份？”）
const ELLIPSIS_FRAGMENT = /^(?:多少|几|为什么|怎么|怎样|如何|哪|谁|什么)[\s\S]{0,4}[呢啊呀嘛]?[？?]$/;

// 判断一个用户问题是否依赖上文：代词/指示词，或短省略式追问。
// 注意“请问深圳的面积是多少？”这类完整问句虽然短，但不带上文指代，不算。
export function detectContextDependence(text) {
  const q = String(text ?? '').trim();
  const cues = [];
  for (const re of COREF_CUES) {
    const m = q.match(re);
    if (m) cues.push(m[0]);
  }
  if (/[？?]/.test(q)) {
    if (q.length <= 12 && ELLIPSIS_CONNECTOR.test(q)) cues.push('ellipsis');
    else if (q.length <= 8 && ELLIPSIS_FRAGMENT.test(q)) cues.push('ellipsis');
  }
  return { dependent: cues.length > 0, cues: [...new Set(cues)] };
}

// 把会话日志构造成多轮评测项。
// session: { id, noise?, turns: [{ role:'user'|'assistant', content, gold?, coref? }] }
// 对每个 user 轮：coref 显式标注优先，否则用 detectContextDependence 判；
// context 保留该轮之前的对话（最多 maxContextTurns 轮）；
// gold 取 turn.gold，没有就取其后第一条 assistant 回复。
// 输出按 id 排序；limit 抽样用固定 seed 的洗牌，同 seed 同结果。
export function buildMultiTurnItems(sessions, {
  seed = 1,
  limit = Infinity,
  maxContextTurns = 6,
  includeSelfContained = true,
  keyOf = (t) => t.content,
} = {}) {
  const items = [];
  for (const s of sessions ?? []) {
    const turns = s.turns ?? [];
    turns.forEach((turn, i) => {
      if (turn.role !== 'user') return;
      const question = keyOf(turn);
      const dep = turn.coref === true
        ? { dependent: true, cues: turn.cues ?? ['tag'] }
        : turn.coref === false
          ? { dependent: false, cues: [] }
          : detectContextDependence(question);
      if (!dep.dependent && !includeSelfContained) return;
      const context = turns
        .slice(Math.max(0, i - maxContextTurns), i)
        .map((t) => ({ role: t.role, content: keyOf(t) }));
      let answer = turn.gold ?? null;
      if (answer == null) {
        const next = turns.slice(i + 1).find((t) => t.role === 'assistant');
        answer = next ? keyOf(next) : null;
      }
      items.push({
        id: turn.id ?? `${s.id ?? 's'}#${i}`,
        sessionId: s.id ?? null,
        turnIndex: i,
        question,
        answer,
        coref: dep.dependent,
        cues: dep.cues,
        context,
        noise: turn.noise === true || s.noise === true,
      });
    });
  }
  let out = items;
  if (Number.isFinite(limit) && out.length > limit) {
    out = createRng(seed).shuffle(out).slice(0, limit);
  }
  return out.sort((a, b) => String(a.id).localeCompare(String(b.id), 'en'));
}

// 对照视图：同一条多轮题剥掉上文，模拟旧单轮评测脚本的喂法
export function stripContext(item) {
  return { ...item, context: [] };
}

// 转成旧单轮格式 { q, a }
export function toSingleTurn(item) {
  return { id: item.id, q: item.question, a: item.answer };
}
