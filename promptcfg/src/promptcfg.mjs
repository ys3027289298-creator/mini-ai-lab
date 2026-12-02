
// 条目化提示词配置：规则冲突检测、查重、互斥片段按需注入、确定性拼装、维护方式选型

// ---------- 主题词与重合度 ----------

// 主题词集合：显式 topics 视为原子词；文本取拉丁词与汉字单字/二元组；反义概念打标
function topicSet(rule, lexicon) {
  const s = new Set();
  for (const t of rule.topics ?? []) s.add(String(t));
  const text = String(rule.text ?? '');
  for (const w of text.match(/[a-zA-Z]+/g) ?? []) s.add(w.toLowerCase());
  for (const seg of text.match(/\p{Script=Han}+/gu) ?? []) {
    for (const ch of seg) s.add(ch);
    for (let i = 0; i < seg.length - 1; i++) s.add(seg.slice(i, i + 2));
  }
  for (const hit of lexiconHits(text, lexicon)) s.add('$' + hit.concept);
  return s;
}

// Jaccard 重合度；两边都为空时记 0
export function topicOverlap(a, b, opts = {}) {
  const lexicon = opts.lexicon ?? DEFAULT_ANTONYMS;
  const A = topicSet(a, lexicon), B = topicSet(b, lexicon);
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

// ---------- 结论相反检测 ----------

// 反义表：同一概念下左右两侧标记词，命中即说明结论指向相反
export const DEFAULT_ANTONYMS = [
  { concept: '篇幅', left: '简洁', right: '详细' },
  { concept: '篇幅', left: '简洁', right: '完整' },
  { concept: '篇幅', left: '简短', right: '详尽' },
  { concept: '篇幅', left: '简短', right: '完整' },
  { concept: '许可', left: '禁止', right: '允许' },
  { concept: '强制', left: '不要', right: '必须' },
  { concept: '强制', left: '禁止', right: '要求' },
  { concept: '取舍', left: '省略', right: '保留' },
  { concept: '推理', left: '直接', right: '分步' },
];

function lexiconHits(text, lexicon) {
  const hits = [];
  for (const pair of lexicon) {
    const hasL = text.includes(pair.left), hasR = text.includes(pair.right);
    if (hasL || hasR) hits.push({ ...pair, side: hasL && !hasR ? 'L' : hasR && !hasL ? 'R' : 'both' });
  }
  return hits;
}

function normPolarity(p) {
  if (p === 1 || p === 'pos' || p === 'positive') return 1;
  if (p === -1 || p === 'neg' || p === 'negative') return -1;
  return 0;
}

// 结论相反：显式极性相反，或同一反义概念各站一边
export function detectContrary(a, b, { lexicon = DEFAULT_ANTONYMS } = {}) {
  const pa = normPolarity(a.polarity), pb = normPolarity(b.polarity);
  if (pa !== 0 && pb !== 0 && pa === -pb) return { contrary: true, reason: 'polarity' };
  const ha = new Map(lexiconHits(String(a.text ?? ''), lexicon).map((h) => [h.concept, h.side]));
  for (const h of lexiconHits(String(b.text ?? ''), lexicon)) {
    const side = ha.get(h.concept);
    if (side && side !== 'both' && h.side !== 'both' && side !== h.side) {
      return { contrary: true, reason: 'lexicon', concept: h.concept };
    }
  }
  return { contrary: false };
}

// ---------- 冲突对与查重 ----------

function ruleId(r, i) { return r.id ?? i; }

// 冲突对：主题词重合度超过阈值 且 结论相反
export function findConflicts(rules, { threshold = 0.5, lexicon = DEFAULT_ANTONYMS } = {}) {
  const out = [];
  for (let i = 0; i < rules.length; i++) {
    for (let j = i + 1; j < rules.length; j++) {
      const overlap = topicOverlap(rules[i], rules[j], { lexicon });
      const c = detectContrary(rules[i], rules[j], { lexicon });
      if (overlap > threshold && c.contrary) {
        out.push({ a: ruleId(rules[i], i), b: ruleId(rules[j], j), overlap, reason: c.reason, concept: c.concept });
      }
    }
  }
  return out;
}

// 查重：重合度很高但不构成相反结论的规则对，供条目化配置自动去重
export function findDuplicates(rules, { threshold = 0.8, lexicon = DEFAULT_ANTONYMS } = {}) {
  const out = [];
  for (let i = 0; i < rules.length; i++) {
    for (let j = i + 1; j < rules.length; j++) {
      const overlap = topicOverlap(rules[i], rules[j], { lexicon });
      const c = detectContrary(rules[i], rules[j], { lexicon });
      if (overlap > threshold && !c.contrary) {
        out.push({ a: ruleId(rules[i], i), b: ruleId(rules[j], j), overlap });
      }
    }
  }
  return out;
}

// ---------- 互斥附加片段与按需注入 ----------

// 互斥校验：同一意图只能挂一个片段，否则按需注入会产生组合爆炸
export function validateSnippets(snippets) {
  const byIntent = new Map();
  for (const sn of snippets) {
    for (const intent of sn.intents ?? []) {
      const arr = byIntent.get(intent) ?? [];
      arr.push(sn.id);
      byIntent.set(intent, arr);
    }
  }
  const violations = [...byIntent.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([intent, ids]) => ({ intent, ids: [...ids].sort(String) }));
  return { ok: violations.length === 0, violations };
}

// 按需注入：同一时刻最多返回一个片段；多个匹配时按 id 排序取第一个，保证可重放
export function injectSnippet(snippets, intent) {
  const matched = snippets
    .filter((sn) => (sn.intents ?? []).includes(intent))
    .sort((x, y) => String(x.id).localeCompare(String(y.id)));
  return matched[0] ?? null;
}

// ---------- 位置布局与确定性拼装 ----------

const byId = (x, y) => String(x.id).localeCompare(String(y.id));

function isStrong(r) {
  return r.strong === true || (r.strong === undefined && typeof r.priority === 'number' && r.priority >= 3);
}

// 强约束放头尾、背景信息放中间；显式 tier 优先，其余强约束按 id 排序后平分到头尾
export function layout(rules) {
  const sorted = [...rules].sort(byId);
  const head = [], body = [], tail = [];
  const strong = sorted.filter(isStrong);
  const headCount = Math.ceil(strong.length / 2);
  strong.forEach((r, i) => {
    const tier = r.tier ?? (i < headCount ? 'head' : 'tail');
    (tier === 'tail' ? tail : head).push(r);
  });
  for (const r of sorted) {
    if (!isStrong(r)) (r.tier === 'tail' ? tail : r.tier === 'head' ? head : body).push(r);
  }
  head.sort(byId); body.sort(byId); tail.sort(byId);
  return { head, body, tail };
}

// 确定性拼装：同一份配置重放两次结果必须完全一致（含注入片段与块顺序）
export function assemble({ rules = [], snippets = [], intent = null } = {}) {
  const { head, body, tail } = layout(rules);
  const sn = intent === null ? null : injectSnippet(snippets, intent);
  const blocks = [
    ...head.map((r) => ({ id: r.id, tier: 'head', text: r.text })),
    ...body.map((r) => ({ id: r.id, tier: 'body', text: r.text })),
    ...(sn ? [{ id: sn.id, tier: 'snippet', text: sn.text }] : []),
    ...tail.map((r) => ({ id: r.id, tier: 'tail', text: r.text })),
  ];
  return { blocks, text: blocks.map((b) => b.text).join('\n\n'), injected: sn ? sn.id : null };
}

// ---------- 维护方式选型 ----------

// 两种维护方式按冲突检出率（高者优）与维护成本（低者优）排序
export function rankStrategies(strategies) {
  return [...strategies]
    .map((s, i) => ({ ...s, rank: i }))
    .sort((a, b) =>
      (b.conflictDetectionRate - a.conflictDetectionRate) ||
      (a.maintenanceCost - b.maintenanceCost) ||
      String(a.name).localeCompare(String(b.name)))
    .map((s, i) => ({ ...s, rank: i + 1 }));
}

export function chooseStrategy(strategies) {
  return rankStrategies(strategies)[0] ?? null;
}
