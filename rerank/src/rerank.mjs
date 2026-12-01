
// 重排：分数变换、阈值截断、多样性惩罚、确定性排序、采样/分桶模式
//
// 确定性约定（决策依据见 rerank/DESIGN.md）：
// 1. 默认 mode='deterministic'：推理关闭采样（等价 temperature=0 贪心），
//    整条主路径不调用 Math.random，同一批查询调多少次顺序都一样；
// 2. 同分不再按输入下标排——输入顺序来自并发召回、本身不固定。
//    tie-break 只依赖条目自身：稳定 id → 内容指纹 → 规范化内容串，
//    比较器对候选的任意排列输出同一顺序；
// 3. 探索型场景不强行确定性，改用 mode='bucketed' 把随机性按用户分桶：
//    种子由 userId+queryId 哈希派生，同一用户同一查询结果稳定，
//    差异只发生在不同用户之间。

// 重排模型常用的分数变换
export function sigmoid(x) { return 1 / (1 + Math.exp(-x)); }

// 模型分数转 0-1，便于和阈值比较
export function normalizeScores(items, key = 'score') {
  const vals = items.map((x) => x[key]);
  const min = Math.min(...vals), max = Math.max(...vals);
  const span = max - min;
  return items.map((x) => ({ ...x, norm: span === 0 ? 0.5 : (x[key] - min) / span }));
}

export function cutByThreshold(items, threshold, key = 'norm') {
  return items.filter((x) => (x[key] ?? 0) >= threshold);
}

// ---------- 确定性基础：哈希、PRNG、规范化指纹 ----------

// FNV-1a 32 位哈希：纯字符串运算、跨进程/跨机器稳定，不依赖 crypto 或随机源
export function hashString(str) {
  let h = 0x811c9dc5;
  const s = String(str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// 确定性 PRNG（mulberry32）：同 seed 必出同序列，用于离线评测与采样复现
export function createRng(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 稳定序列化：对象键排序、数组保序，使 {a:1,b:2} 与 {b:2,a:1} 得到同一指纹
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

// 内容指纹默认剔除的字段：打分/归一化/排序过程量，不是条目稳定内容
const DEFAULT_FINGERPRINT_EXCLUDE = ['score', 'norm', 'rank', '_rank', '_sampled', 'idx', 'index'];

// 没有稳定 id 时，用条目稳定内容的哈希充当身份；exclude/keys 可按业务调整
export function contentFingerprint(item, { exclude = DEFAULT_FINGERPRINT_EXCLUDE, keys = null } = {}) {
  const src = item && typeof item === 'object' ? item : { value: item };
  const picked = {};
  if (keys) {
    for (const k of keys) if (k in src) picked[k] = src[k];
  } else {
    const skip = new Set(exclude);
    for (const [k, v] of Object.entries(src)) if (!skip.has(k)) picked[k] = v;
  }
  return hashString(canonicalJson(picked)).toString(16).padStart(8, '0');
}

// 稳定身份键：有非空 id 就用 id（带类型前缀，避免数字 1 与字符串 '1' 撞键）；
// 没有稳定 id 才退化为内容指纹。只依赖条目自身，与输入位置无关。
export function identityKey(item, { idKey = 'id', fingerprint = {} } = {}) {
  const id = item?.[idKey];
  if (id !== undefined && id !== null && String(id) !== '') {
    return `id:${typeof id}:${String(id)}`;
  }
  return `fp:${contentFingerprint(item, fingerprint)}`;
}

function compareLex(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function finiteNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function stableIdOf(item, { idKey = 'id' } = {}) {
  const id = item?.[idKey];
  if (id === undefined || id === null || String(id) === '') return null;
  return id;
}

const NUMERIC_ID = /^-?\d+(?:\.\d+)?$/;

// tie-break 规则（分数相同时依次生效，全部只依赖条目自身）：
//   1) 两者都有稳定 id：数值 id 按数值升序，否则按 id 字符串字典序；
//      同 id 但内容不同（重复 id）再比规范化内容串；
//   2) 恰有一方有稳定 id：有 id 的一类在前（固定类别序，不看输入位置）；
//   3) 都没有稳定 id：按稳定内容指纹升序，指纹碰撞再比规范化内容串。
// 该比较器是全序且对输入排列不变。
export function compareTie(a, b, opts = {}) {
  const idKey = opts.idKey ?? 'id';
  const fpOpts = opts.fingerprint ?? {};
  const ia = stableIdOf(a, { idKey });
  const ib = stableIdOf(b, { idKey });

  if (ia !== null && ib !== null) {
    const sa = String(ia), sb = String(ib);
    if (NUMERIC_ID.test(sa.trim()) && NUMERIC_ID.test(sb.trim())) {
      const na = Number(sa), nb = Number(sb);
      if (na !== nb) return na < nb ? -1 : 1;
    }
    if (sa !== sb) return compareLex(sa, sb);
    return compareLex(canonicalJson(a), canonicalJson(b));
  }
  if (ia !== null || ib !== null) return ia !== null ? -1 : 1;

  const fa = contentFingerprint(a, fpOpts);
  const fb = contentFingerprint(b, fpOpts);
  if (fa !== fb) return compareLex(fa, fb);
  return compareLex(canonicalJson(a), canonicalJson(b));
}

// 全序比较器：分数降序 → 稳定身份 tie-break
export function compareRanked(a, b, opts = {}) {
  const scoreKey = opts.scoreKey ?? 'score';
  const va = finiteNumber(a?.[scoreKey]);
  const vb = finiteNumber(b?.[scoreKey]);
  if (va !== vb) return vb - va;
  return compareTie(a, b, opts);
}

// 确定性排序：返回新数组，输出只由分数与稳定身份决定
export function deterministicSort(items, opts = {}) {
  return [...(items ?? [])].sort((a, b) => compareRanked(a, b, opts));
}

// 稳定排序（旧接口保留）：分数降序；同分按稳定身份 tie-break，
// 不再按输入下标——并发召回的输入顺序不再能影响结果。
export function stableSort(items, key = 'score') {
  return deterministicSort(items, { scoreKey: key });
}

// 多样性：同源过多时降权，避免一条来源刷屏。
// 惩罚层级按「同源内原始分降序 + 稳定 tie」分配，而不是输入出现次序，
// 这样召回并发完成、各路顺序变化时，每个条目拿到的惩罚分值不变。
export function diversify(items, { penalty = 0.5, keyOf = (x) => x.source, scoreKey = 'score' } = {}) {
  const groups = new Map();
  for (const x of items ?? []) {
    const k = keyOf(x);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(x);
  }
  const weighted = [];
  for (const list of groups.values()) {
    const ordered = deterministicSort(list, { scoreKey });
    ordered.forEach((x, n) => {
      weighted.push({ ...x, score: finiteNumber(x[scoreKey]) * Math.pow(penalty, n) });
    });
  }
  return deterministicSort(weighted, { scoreKey });
}

// Gumbel 极值噪声：u∈(0,1) → 采样扰动；Plackett-Luce / Gumbel-max 采样用
export function gumbelNoise(u) {
  const x = Math.min(Math.max(u, 1e-12), 1 - 1e-12);
  return -Math.log(-Math.log(x));
}

// 采样排序（模拟重排模型推理时采样没关的旧行为）：
// temperature>0 时给每个条目加 Gumbel 扰动后排序；rng 默认 Math.random，
// 所以同一查询两次调用顺序可能不同；注入 createRng(seed) 可复现。
// temperature<=0 直接走贪心确定性排序。
export function sampleRanking(items, { scoreKey = 'score', temperature = 1, rng = Math.random } = {}) {
  if (!(temperature > 0)) return deterministicSort(items, { scoreKey });
  const perturbed = (items ?? []).map((x) => {
    const base = finiteNumber(x?.[scoreKey]);
    return { ...x, _sampled: base / temperature + gumbelNoise(rng()) };
  });
  return deterministicSort(perturbed, { scoreKey: '_sampled' });
}

// 用户分桶种子：同一 用户+查询+盐 永远得到同一种子
export function bucketSeed({ userId, queryId = '', salt = 'rerank-bucket-v1' } = {}) {
  return hashString(`${salt}\u0000${userId ?? 'anon'}\u0000${queryId ?? ''}`);
}

// 分桶随机排序（探索场景的显式随机）：
// 噪声由「桶种子 + 条目稳定身份」哈希派生，而不是按数组位置抽随机数，
// 因此：同一用户同一查询重复调用一致；候选被召回乱序传入也一致；
// 不同 userId 得到不同噪声，探索差异只跨用户存在。
export function bucketedRanking(items, { seed, temperature = 1, scoreKey = 'score' } = {}) {
  if (!(temperature > 0)) return deterministicSort(items, { scoreKey });
  const baseSeed = seed >>> 0;
  const perturbed = (items ?? []).map((x) => {
    const base = finiteNumber(x?.[scoreKey]);
    const u = hashString(`${baseSeed}:${identityKey(x)}`) / 4294967296;
    return { ...x, _sampled: base / temperature + gumbelNoise(u) };
  });
  return deterministicSort(perturbed, { scoreKey: '_sampled' });
}

const DEFAULT_RERANK_OPTIONS = {
  mode: 'deterministic', // deterministic（默认，关采样）| sampled（显式采样）| bucketed（用户分桶探索）
  temperature: 0, // 采样温度；deterministic 模式忽略，sampled/bucketed 未显式给定时按 1
  normalize: false, // 是否先做 min-max 归一化（生成 norm 字段供阈值使用）
  threshold: null, // 归一化分数阈值，null 表示不截断
  diversify: true, // true=默认多样性惩罚；false=关闭；对象= diversify 的参数
  scoreKey: 'score', // 模型分数字段
  seed: null, // sampled 模式的复现种子
  rng: null, // sampled 模式注入随机源（默认 Math.random）
  userId: null, // bucketed 模式的用户分桶键（也可放在 query.userId）
  queryId: null, // bucketed 模式的查询键（缺省取 query.id/queryId/q）
  salt: 'rerank-bucket-v1', // 分桶盐，换盐可整体重分桶
};

// 单条查询重排：归一化 → 阈值截断 → 多样性惩罚 → 按模式排序
export function rerank(query, candidates, options = {}) {
  const o = { ...DEFAULT_RERANK_OPTIONS, ...options };
  let items = (candidates ?? []).map((x) => ({ ...x }));

  if (o.normalize) items = normalizeScores(items, o.scoreKey);
  if (o.threshold != null) items = cutByThreshold(items, o.threshold, 'norm');

  if (o.diversify) {
    const dOpts = o.diversify === true ? {} : o.diversify;
    items = diversify(items, { scoreKey: o.scoreKey, ...dOpts });
  }
  // 开启多样性后分数写入统一的 score 字段；关闭时沿用调用方指定的分数字段
  const rankKey = o.diversify ? 'score' : o.scoreKey;

  const qid = o.queryId ?? query?.id ?? query?.queryId ?? query?.q ?? '';
  const uid = o.userId ?? query?.userId ?? query?.uid ?? query?.user?.id ?? null;

  if (o.mode === 'sampled') {
    const rng = o.rng ?? (o.seed != null ? createRng(o.seed) : Math.random);
    return sampleRanking(items, { scoreKey: rankKey, temperature: o.temperature || 1, rng });
  }
  if (o.mode === 'bucketed') {
    return bucketedRanking(items, {
      seed: bucketSeed({ userId: uid, queryId: qid, salt: o.salt }),
      temperature: o.temperature || 1,
      scoreKey: rankKey,
    });
  }
  // deterministic：默认路径，无随机源，全序确定性排序
  return deterministicSort(items, { scoreKey: rankKey });
}

// 批量重排：每条查询返回 { queryId, userId, ids, keys, order }
// keys 是稳定身份键序列（无 id 的条目用内容指纹），用于跨次/跨乱序比对
export function rerankBatch(queries, options = {}) {
  return (queries ?? []).map((q) => {
    const candidates = q?.candidates ?? q?.items ?? q?.docs ?? [];
    const queryId = q?.id ?? q?.queryId ?? q?.q ?? null;
    const userId = q?.userId ?? q?.uid ?? q?.user?.id ?? null;
    const order = rerank(q, candidates, { ...options, queryId: options.queryId ?? queryId, userId: options.userId ?? userId });
    return {
      queryId,
      userId,
      ids: order.map((x) => x.id),
      keys: order.map((x) => identityKey(x)),
      order,
    };
  });
}

// 验收口径：同一批查询的稳定键顺序序列；调两次应 deepEqual
export function batchOrderKeys(queries, options = {}) {
  return rerankBatch(queries, options).map((r) => r.keys);
}
