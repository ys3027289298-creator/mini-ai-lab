
// 向量化：分词、词频、归一化、相似度，以及入库、索引和版本一致性
//
// 事故复盘（召回率掉三成，模型和语料都没换）：
// 1. 归一化除以了平方和，应该除以平方和的平方根（模长）。除完模长必须为一。
// 2. 余弦必须除以两个模长之积；裸点积没有上界。写入时断言落在 [-1, 1]。
// 3. 中文按字切会让同义词相似度虚高；切法按业务同义词组的相似度差来定。
// 4. 分词规则变更后只增量写入、旧向量没重算；规则/模型版本对不上必须全量重算。
// 5. 索引由定时任务每天重建；模型版本和规则版本任一对不上，检索结果都不能用。

export class VectorizeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'VectorizeError';
    this.code = code;
  }
}

export const DAY_MS = 24 * 60 * 60 * 1000;

const EPS = 1e-9;
const COSINE_EPS = 1e-6;
const HAN = /[一-龥]/;
const WORD_CHAR = /[a-z0-9]/;

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const round4 = (x) => Math.round(x * 10000) / 10000;

// ---------- 分词 ----------

// 词法切分：非字母/数字/汉字一律当分隔符。
// 连续汉字会保持为一个片段，不做按字或按词的区分；真正的两种切法见
// tokensByChar / tokensByWord。
export function tokens(text) {
  return String(text ?? '').toLowerCase().split(/[^a-z0-9一-龥]+/).filter(Boolean);
}

// 按字切：汉字逐字，英文/数字按词。
// 同义词共享的字会互相拉高相似度，共享字的无关词也会被一起拉高，不适合做检索。
export function tokensByChar(text) {
  const s = String(text ?? '').toLowerCase();
  const out = [];
  let buf = '';
  for (const ch of s) {
    if (WORD_CHAR.test(ch)) { buf += ch; continue; }
    if (buf) { out.push(buf); buf = ''; }
    if (HAN.test(ch)) out.push(ch);
  }
  if (buf) out.push(buf);
  return out;
}

// 词典：数组/Set 的每个词映射到自身；对象是按「词面 → 规范词」的映射，
// 业务用规范词把同义词收敛到同一个 token（如 汽车、轿车 都归到 汽车）。
function lexiconMap(lexicon) {
  const map = new Map();
  const add = (surface, canonical) => {
    const s = String(surface).toLowerCase();
    if (s) map.set(s, String(canonical ?? surface).toLowerCase());
  };
  if (lexicon instanceof Set) for (const w of lexicon) add(w, w);
  else if (Array.isArray(lexicon)) for (const w of lexicon) add(w, w);
  else if (lexicon && typeof lexicon === 'object') {
    for (const [k, v] of Object.entries(lexicon)) add(k, v || k);
  }
  return map;
}

// 按词切：用业务词典做最大正向匹配；词典外的汉字退回单字，英文/数字按词。
// 词典由业务维护，词典决定词边界与规范词，进而决定同义词在向量空间里的距离。
export function tokensByWord(text, lexicon = []) {
  const dict = lexiconMap(lexicon);
  let maxLen = 1;
  for (const w of dict.keys()) maxLen = Math.max(maxLen, w.length);
  const s = String(text ?? '').toLowerCase();
  const out = [];
  let buf = '';
  const flush = () => { if (buf) { out.push(buf); buf = ''; } };
  for (let i = 0; i < s.length;) {
    const ch = s[i];
    if (WORD_CHAR.test(ch)) { buf += ch; i++; continue; }
    flush();
    if (!HAN.test(ch)) { i++; continue; }
    let matched = null;
    for (let len = Math.min(maxLen, s.length - i); len >= 1; len--) {
      const w = s.slice(i, i + len);
      if (dict.has(w)) { matched = { len, canonical: dict.get(w) }; break; }
    }
    if (matched) { out.push(matched.canonical); i += matched.len; }
    else { out.push(ch); i++; }
  }
  flush();
  return out;
}

// ---------- 词频 ----------

// 词频：次数除以总数，所有分量相加等于一。
export function tfFrom(tokenList) {
  const t = Array.isArray(tokenList) ? tokenList : [];
  if (!t.length) return {};
  const map = new Map();
  for (const x of t) map.set(x, (map.get(x) ?? 0) + 1);
  const out = {};
  for (const [k, v] of map) out[k] = v / t.length;
  return out;
}

export function tf(text) {
  return tfFrom(tokens(text));
}

// ---------- 归一化 ----------

// 模长：各分量平方和的平方根。模长的平方才等于平方和。
export function norm(vec) {
  const values = Array.isArray(vec) ? vec : Object.values(vec ?? {});
  return Math.sqrt(values.reduce((a, x) => a + x * x, 0));
}

// 归一化：除以模长，除完向量长度为一。
// 事故里的实现除的是平方和（模长的平方），长度不再是一，文档之间的尺度会差出数量级。
export function normalize(vec) {
  const n = norm(vec);
  if (Array.isArray(vec)) return vec.map((x) => (n ? x / n : 0));
  const out = {};
  for (const [k, x] of Object.entries(vec ?? {})) out[k] = n ? x / n : 0;
  return out;
}

// 写入前断言：非零向量的模长必须为一。
export function assertUnitNorm(vec, { eps = EPS } = {}) {
  const n = norm(vec);
  if (n !== 0 && Math.abs(n - 1) > eps) {
    throw new VectorizeError('NON_UNIT_VECTOR', `向量模长应为 1，实际为 ${n}`);
  }
  return true;
}

// ---------- 相似度 ----------

export function dot(a, b) {
  const left = a ?? {};
  const right = b ?? {};
  let sum = 0;
  for (const k in left) sum += left[k] * (right[k] ?? 0);
  return sum;
}

// 余弦：点积除以两个模长之积。两个向量都不为单位长度时也能算，结果仍落在 [-1, 1]。
export function cosine(a, b) {
  const left = a ?? {};
  const right = b ?? {};
  let d = 0, na = 0, nb = 0;
  for (const k in left) { d += left[k] * (right[k] ?? 0); na += left[k] ** 2; }
  for (const k in right) nb += right[k] ** 2;
  if (!na || !nb) return { value: 0 };
  return { value: Math.round((d / Math.sqrt(na * nb)) * 10000) / 10000 };
}

// 余弦的值域只由 [-1, 1] 定出；落在区间外说明算错了（例如把点积当余弦用）。
export function assertCosineRange(value, { eps = COSINE_EPS } = {}) {
  if (!Number.isFinite(value) || value < -1 - eps || value > 1 + eps) {
    throw new VectorizeError('COSINE_OUT_OF_RANGE', `余弦应落在 [-1, 1]，实际为 ${value}`);
  }
  return value;
}

export function cosineChecked(a, b) {
  const value = cosine(a, b).value;
  assertCosineRange(value);
  return { value };
}

// 写入时的一次断言：模长为一、自相似为一、与已有向量的余弦都在区间内。
export function validateStoredVector(vec, others = []) {
  assertUnitNorm(vec);
  assertCosineRange(cosine(vec, vec).value);
  for (const other of others) assertCosineRange(cosine(vec, other).value);
  return true;
}

// 存量审计：事故修复后要能查出哪些旧向量不是单位长度、哪些余弦越界。
export function auditVectors(entries = []) {
  const list = [...entries];
  const bad = [];
  for (const entry of list) {
    const n = norm(entry.vec);
    if (n !== 0 && Math.abs(n - 1) > EPS) {
      bad.push({ id: entry.id, reason: 'non_unit_norm', norm: n });
    }
  }
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const value = cosine(list[i].vec, list[j].vec).value;
      if (value < -1 - COSINE_EPS || value > 1 + COSINE_EPS) {
        bad.push({ id: [list[i].id, list[j].id], reason: 'cosine_out_of_range', value });
      }
    }
  }
  return { ok: bad.length === 0, checked: list.length, bad };
}

// ---------- 截断 ----------

// 截断：维度上限由存储成本定出，超出的按权重砍。
// 截断会改变模长，存库前必须重新归一化并再断言一次。
export function trim(vec, max) {
  const keys = Object.keys(vec ?? {}).sort((a, b) => vec[b] - vec[a]);
  const out = {};
  for (const k of keys.slice(0, max)) out[k] = vec[k];
  return normalize(out);
}

// ---------- 编码与确定性 ----------

// 编码：分词 → 词频 → 归一化。版本随向量一起带出，入库时必须一起记。
export function encode(text, { tokenizer = tokens, modelVersion = null, rulesVersion = null } = {}) {
  const list = tokenizer(text);
  const vec = normalize(tfFrom(list));
  if (Object.keys(vec).length) assertUnitNorm(vec);
  return { vec, modelVersion, rulesVersion };
}

function canonicalEntries(vec) {
  return Object.keys(vec ?? {}).sort().map((k) => [k, vec[k]]);
}

// 同一段文本编码两次必须得到同样的向量；不同说明分词里混进了随机成分。
export function sameVector(a, b) {
  const left = canonicalEntries(a);
  const right = canonicalEntries(b);
  if (left.length !== right.length) return false;
  return left.every(([k, v], i) => right[i][0] === k && right[i][1] === v);
}

export function assertDeterministic(tokenizer, samples, { modelVersion = null, rulesVersion = null } = {}) {
  for (const text of samples) {
    const a = encode(text, { tokenizer, modelVersion, rulesVersion }).vec;
    const b = encode(text, { tokenizer, modelVersion, rulesVersion }).vec;
    if (!sameVector(a, b)) {
      throw new VectorizeError('NON_DETERMINISTIC', `同一文本两次编码结果不同：${String(text).slice(0, 40)}`);
    }
  }
  return true;
}

// ---------- 分词路线选择 ----------

export function similarity(a, b, tokenizer = tokens) {
  return cosine(tfFrom(tokenizer(a)), tfFrom(tokenizer(b))).value;
}

// 一组同义词、一组无关词的相似度画像。
// separation = 同义词相似度 - 无关词相似度，越大越适合检索。
export function tokenizerProfile(tokenizer, { synonyms = [], unrelated = [] } = {}) {
  const pairScores = (group) => {
    const out = [];
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) out.push(similarity(group[i], group[j], tokenizer));
    }
    return out;
  };
  const intraPairs = synonyms.flatMap(pairScores);
  const interPairs = unrelated.map(([a, b]) => similarity(a, b, tokenizer));
  const intra = mean(intraPairs);
  const inter = mean(interPairs);
  return {
    intra: round4(intra),
    inter: round4(inter),
    separation: round4(intra - inter),
    groupMeans: synonyms.map((g) => round4(mean(pairScores(g)))),
  };
}

// 比较按字切和按词切。判据是同一组同义词在两种切法下的相似度差（synonymGap）：
// 两种切法给出的相似度差得越大，说明其中一种把同义词距离改得越多。
// 但相似度本身不是目标——同义词要近、无关词要远，真正决定能否检索的是分离度。
// 分离度相同（差在噪声内）时两种切法都可用，不判定谁不适合。
export function compareTokenizers(data, { lexicon = [], eps = 0.01 } = {}) {
  const char = tokenizerProfile(tokensByChar, data);
  const word = tokenizerProfile((text) => tokensByWord(text, lexicon), data);
  const synonymGap = round4(char.intra - word.intra);
  const gap = Math.abs(synonymGap);
  const separationGap = round4(word.separation - char.separation);
  const distinguishable = Math.abs(separationGap) > eps;
  const winner = !distinguishable ? null : separationGap > 0 ? 'word' : 'char';
  return {
    char,
    word,
    synonymGap,
    gap,
    separationGap,
    winner,
    unsuitable: winner === 'word' ? 'char' : winner === 'char' ? 'word' : null,
  };
}

// ---------- 版本 ----------

export function versionsMatch(a, b) {
  return Boolean(a) && Boolean(b)
    && a.modelVersion === b.modelVersion
    && a.rulesVersion === b.rulesVersion;
}

export function assertVersions(stored, current, { what = '向量' } = {}) {
  if (!versionsMatch(stored, current)) {
    throw new VectorizeError(
      'VERSION_MISMATCH',
      `${what}版本不一致：记录 model=${stored?.modelVersion} rules=${stored?.rulesVersion}，当前 model=${current?.modelVersion} rules=${current?.rulesVersion}`,
    );
  }
  return true;
}

// ---------- 向量库（模拟数据库向量列 + 定时索引） ----------

export function createVectorStore({
  modelVersion,
  rulesVersion,
  tokenizer = tokens,
  now = () => Date.now(),
  indexIntervalMs = DAY_MS,
} = {}) {
  if (!modelVersion) throw new VectorizeError('MISSING_VERSION', '模型版本必须记录');
  if (!rulesVersion) throw new VectorizeError('MISSING_VERSION', '分词规则版本必须记录');

  let model = String(modelVersion);
  let rules = String(rulesVersion);
  let tokenize = tokenizer;
  const rows = new Map();
  let index = null;

  const current = () => ({ modelVersion: model, rulesVersion: rules });
  const encodeText = (text) => encode(text, { tokenizer: tokenize, modelVersion: model, rulesVersion: rules });
  const otherVectors = (id) => [...rows.values()].filter((r) => r.id !== id).map((r) => r.vec);

  return {
    get currentVersions() { return current(); },
    get size() { return rows.size; },
    get indexInfo() {
      if (!index) return null;
      const pending = [...rows.keys()].filter((id) => !index.ids.includes(id)).length;
      return { ...index, ids: [...index.ids], pending };
    },

    // 写入：用当前模型 + 规则编码；归一化模长为一、余弦区间在这里断言。
    put(id, text, { at = now() } = {}) {
      if (!id) throw new VectorizeError('MISSING_ID', '写入向量必须有 id');
      const enc = encodeText(text);
      validateStoredVector(enc.vec, otherVectors(id));
      const existed = rows.has(id);
      rows.set(id, {
        id,
        text: String(text ?? ''),
        vec: enc.vec,
        modelVersion: model,
        rulesVersion: rules,
        encodedAt: at,
      });
      return { ok: true, id, added: !existed };
    },

    get(id) { return rows.get(id) ?? null; },

    records() { return [...rows.values()].map((r) => ({ ...r, vec: { ...r.vec } })); },

    // 规则或模型变了，旧向量与新向量不可比：列出要全量重算的 id。
    recomputeNeeded() {
      const stale = [...rows.values()]
        .filter((r) => !versionsMatch(r, current()))
        .map((r) => r.id);
      return { need: stale.length > 0, stale, current: current() };
    },

    // 全量重算：规则变更后必须走这里，不能只增量追加新文档。
    recomputeAll({ at = now() } = {}) {
      for (const r of rows.values()) {
        const enc = encodeText(r.text);
        validateStoredVector(enc.vec);
        r.vec = enc.vec;
        r.modelVersion = model;
        r.rulesVersion = rules;
        r.encodedAt = at;
      }
      const invalidated = Boolean(index);
      index = null; // 向量变了，旧索引立即作废，等下一次定时任务重建
      return { recomputed: rows.size, indexInvalidated: invalidated };
    },

    // 模型升级：旧向量全部不可比，检索在新索引建好之前一律拒绝。
    setModel(nextModel) {
      if (!nextModel) throw new VectorizeError('MISSING_VERSION', '模型版本必须记录');
      model = String(nextModel);
      return current();
    },

    // 规则升级：分词器一起换掉，旧向量要全量重算。
    setRules(nextRules, { tokenizer: nextTokenizer } = {}) {
      if (!nextRules) throw new VectorizeError('MISSING_VERSION', '分词规则版本必须记录');
      rules = String(nextRules);
      if (nextTokenizer) tokenize = nextTokenizer;
      return current();
    },

    // 每天一次的全量建索引任务；还有旧版本向量时拒绝建索引。
    buildIndex({ at = now() } = {}) {
      const need = this.recomputeNeeded();
      if (need.need) return { ok: false, reason: 'stale_vectors', stale: need.stale };
      index = {
        builtAt: at,
        modelVersion: model,
        rulesVersion: rules,
        ids: [...rows.keys()],
      };
      return { ok: true, at, size: index.ids.length, modelVersion: model, rulesVersion: rules };
    },

    // 定时任务的触发判断：没有索引、版本变了、或距上次构建满一天。
    indexDue(at = now()) {
      if (!index) return { due: true, reason: 'no_index' };
      if (!versionsMatch(index, current())) return { due: true, reason: 'version_changed' };
      if (at - index.builtAt >= indexIntervalMs) return { due: true, reason: 'interval' };
      return { due: false, nextAt: index.builtAt + indexIntervalMs };
    },

    // 检索：模型版本和规则版本任一与索引/当前编码器不一致，结果都不能用。
    // client 是前端搜索框随请求带来的版本声明；与索引不一致直接拒绝，不能返回结果。
    search(query, { k = 5, client = null } = {}) {
      if (!index) return { ok: false, reason: 'no_index' };
      if (!versionsMatch(index, current())) {
        return {
          ok: false,
          reason: 'version_mismatch',
          expected: current(),
          got: { modelVersion: index.modelVersion, rulesVersion: index.rulesVersion },
        };
      }
      if (client && !versionsMatch(client, index)) {
        return {
          ok: false,
          reason: 'client_version_mismatch',
          expected: { modelVersion: index.modelVersion, rulesVersion: index.rulesVersion },
          got: { modelVersion: client.modelVersion, rulesVersion: client.rulesVersion },
        };
      }
      const q = encodeText(query);
      if (!versionsMatch(q, index)) {
        return {
          ok: false,
          reason: 'version_mismatch',
          expected: current(),
          got: { modelVersion: q.modelVersion, rulesVersion: q.rulesVersion },
        };
      }
      const hits = index.ids
        .map((id) => ({ id, score: cosine(q.vec, rows.get(id).vec).value }))
        .sort((a, b) => b.score - a.score);
      return { ok: true, hits: hits.slice(0, Math.max(0, k)), indexAt: index.builtAt, versions: current() };
    },

    audit() { return auditVectors([...rows.values()]); },
  };
}
