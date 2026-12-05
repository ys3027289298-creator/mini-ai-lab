
// 长期记忆：分类写入、按适用面召回、按类型分别衰减
// 三个数对应三处设计：写入的类型标签、召回的适用面、分类型的衰减系数

// ---- 类型：事实会过期、偏好长期有效、敏感信息不入库 ----
export const TYPES = { fact: 'fact', preference: 'preference' };
export const SENSITIVE = 'sensitive';

export function normalize(text) {
  return String(text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

// 敏感信息识别：银行卡号、身份证号、手机号（生产环境应换成更严格的校验）
export const SENSITIVE_PATTERNS = [
  { kind: 'bank_card', re: /\b\d{13,19}\b/ },
  { kind: 'id_card', re: /\b\d{17}[\dXx]\b/ },
  { kind: 'phone', re: /\b1\d{10}\b/ },
];

export function detectSensitive(text) {
  const s = String(text ?? '');
  // 身份证先于银行卡：18 位身份证也是长数字串，顺序反了会被误判成卡号
  for (const p of [SENSITIVE_PATTERNS[1], SENSITIVE_PATTERNS[0], SENSITIVE_PATTERNS[2]]) {
    const m = s.match(p.re);
    if (m) return { sensitive: true, kind: p.kind, match: m[0] };
  }
  return { sensitive: false };
}

// 偏好触发词：带明确指令语气的表达，适用面天然是「以后每一轮」
const PREFERENCE_CUES = ['不要', '别再', '不用', '以后都', '每次', '一律', '请别', '记住不要', '我希望', '我偏好'];

// 写入项 = 内容 + 类型标签；类型由「会不会过期、该不该留存」决定
export function classify(text) {
  const hit = detectSensitive(text);
  if (hit.sensitive) return { type: SENSITIVE, ...hit };
  const s = String(text ?? '');
  const isPref = PREFERENCE_CUES.some((cue) => s.includes(cue));
  return { type: isPref ? TYPES.preference : TYPES.fact };
}

// 每轮（按天）保留比例：偏好接近 1，事实衰减快
// 偏好日衰减系数 0.999（半衰期约 693 天），事实 0.97（半衰期约 23 天）
export const DECAY = {
  [TYPES.preference]: { perDay: 0.999, halfLifeDays: Math.log(0.5) / Math.log(0.999) },
  [TYPES.fact]: { perDay: 0.97, halfLifeDays: Math.log(0.5) / Math.log(0.97) },
};

function retention(item, at, decay = DECAY) {
  const days = Math.max(0, (at - item.at) / 86400000);
  return Math.pow(decay[item.type].perDay, days);
}

export function createStore({ limit = 1000, now = () => Date.now(), decay = DECAY } = {}) {
  const items = new Map();

  return {
    // 敏感信息直接拒收；类型可由调用方显式覆盖（对应「用户显式设置」方案）
    write(text, { source = 'chat', type: override, weight = 1 } = {}) {
      const k = normalize(text);
      if (!k) return { ok: false, reason: 'empty' };
      const label = override ?? classify(text).type;
      if (label === SENSITIVE || classify(text).type === SENSITIVE) {
        return { ok: false, reason: 'sensitive', kind: detectSensitive(text).kind };
      }
      const cur = items.get(k);
      if (cur) { cur.hits++; cur.at = now(); cur.weight += weight; return { ok: true, reinforced: true, type: cur.type }; }
      if (items.size >= limit) this.evict();
      items.set(k, { key: k, text: String(text).trim(), source, type: label, weight, hits: 1, at: now() });
      return { ok: true, reinforced: false, type: label };
    },

    // 衰减后的权重，规则按类型分别取
    retention(item, at = now()) {
      return retention(item, at, decay);
    },

    // 召回分两路：偏好适用面广，每一轮常驻注入、不参与相似度竞争；
    // 事实适用面窄，只按与当前问题的相似度按需召回
    recall(query, topK = 5, at = now()) {
      const resident = [];
      const facts = [];
      for (const it of items.values()) {
        if (it.type === TYPES.preference) resident.push(it);
        else facts.push(it);
      }
      const q = normalize(query);
      const scored = facts
        .filter((it) => !q || it.key.includes(q))
        .map((it) => ({ it, s: (q ? 1 : 0.5) * (it.hits + it.weight) * retention(it, at, decay) }))
        .filter((x) => x.s > 0)
        // 同分时按键名兜底，保证重放结果稳定
        .sort((a, b) => (b.s - a.s) || a.it.key.localeCompare(b.it.key))
        .slice(0, topK)
        .map((x) => ({ ...x.it, score: x.s }));
      const always = resident
        .map((it) => ({ ...it, score: retention(it, at, decay) }))
        .sort((a, b) => (b.score - a.score) || a.key.localeCompare(b.key));
      return { resident: always, results: scored, all: [...always, ...scored] };
    },

    // 淘汰：事实先于偏好出局；同类里保留度最低（衰减最狠、最久没用）的先清
    evict(n = 1) {
      const sorted = [...items.values()]
        .sort((a, b) => {
          const rank = (it) => (it.type === TYPES.fact ? 0 : 1);
          const d = rank(a) - rank(b);
          if (d) return d;
          const dr = retention(a, now(), decay) - retention(b, now(), decay);
          return dr !== 0 ? dr : a.key.localeCompare(b.key);
        });
      const out = sorted.slice(0, n).map((x) => x.key);
      for (const k of out) items.delete(k);
      return out;
    },

    // 确定性重放：快照只含不可变状态，给定同一时钟重放两次必须得到同一记忆集合
    snapshot() {
      return [...items.values()].map(({ key, text, source, type, weight, hits, at }) =>
        ({ key, text, source, type, weight, hits, at }));
    },

    // 按快照原样恢复（含 hits/weight/at），不走写入分类与强化逻辑
    restore(snapshot) {
      for (const it of snapshot) items.set(it.key, { ...it });
      return items.size;
    },

    get size() { return items.size; },
  };
}

// 从快照重放：把状态原样装进一个新库，时钟由调用方传入
export function replay(snapshot, opts = {}) {
  const store = createStore(opts);
  store.restore(snapshot);
  return store;
}

// 写入方案对照：自动抽取无感但可能抽错，显式设置准确但要用户动手
// 按覆盖率与打扰程度两个维度打分（均归一到 0..1），等权综合，覆盖率高、打扰低者胜
export function evaluateStrategy({ coverage, interruption }) {
  if ([coverage, interruption].some((v) => typeof v !== 'number' || v < 0 || v > 1)) return null;
  return { coverage, interruption, score: coverage - interruption };
}

export function chooseStrategy(strategies) {
  const valid = strategies
    .map((s) => ({ ...s, m: evaluateStrategy(s) }))
    .filter((s) => s.m);
  if (!valid.length) return null;
  valid.sort((a, b) => (b.m.score - a.m.score) || a.name.localeCompare(b.name));
  return { name: valid[0].name, ...valid[0].m };
}
