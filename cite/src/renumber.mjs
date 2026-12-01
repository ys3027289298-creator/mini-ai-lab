
// 引用重编号：编号在生成完成之后、基于回答里实际出现的标记重新分配。
//
// 背景（题面错位问题）：检索阶段给 N 个片段分配临时编号 oldIndex（1..N，
// 通常按相关度/召回顺序）；生成回答时只实际引用其中 M 个，被丢弃的片段
// 仍占着旧编号的位置。若正文沿用旧编号、底部列表却按「被引用子集」重新
// 顺序编号（或反过来），正文 [3] 与底部第 3 条就会指向不同来源。
//
// 本模块用一次纯函数调用同时完成：
//   1. 从成稿正文解析实际标记，算出错位比例 δ = 1 - M/N；
//   2. 按选定的「编号↔顺序」规则（出现顺序 / 来源顺序）给实际引用单元
//      分配连续新编号，并把正文标记单遍改写为新编号；
//   3. 重建与新编号严格同序的来源列表（编号顺序 == 列表顺序，绝不事后
//      按相关度重排），并给出 old -> new 映射。
// 同一份输入调用任意次，结果逐字段相同；检索表数组换遍历顺序（只要
// oldIndex 显式）映射不变。

export const NUMBERING_TIMING = 'post_generation'; // 结论一：生成完成后才分配正式编号

export const ORDER_OCCURRENCE = 'occurrence'; // 按标记在正文中的首次出现顺序（从上往下读）
export const ORDER_SOURCE = 'source'; // 按来源的规范顺序（先看底部来源列表的产品形态）

export const DUPLICATE_MERGE = 'merge'; // 同一来源合并成一个编号
export const DUPLICATE_PER_ENTRY = 'perEntry'; // 每个被引用片段各一个编号（同源列表重复）
export const DUPLICATE_MERGE_ANNOTATED = 'mergeAnnotated'; // 合并为一个编号，但标注引用次数

export const DEFAULT_ORDER = ORDER_OCCURRENCE; // 聊天式回答默认从上往下读
export const DEFAULT_DUPLICATE_POLICY = DUPLICATE_MERGE_ANNOTATED; // 指标排序后的选定策略
export const DEFAULT_RENUMBER_RATIO_THRESHOLD = 0; // δ 触发阈值：0 表示任何丢弃都触发重编号

export const ORDER_LABELS = {
  [ORDER_OCCURRENCE]: '按出现顺序',
  [ORDER_SOURCE]: '按来源顺序',
};

export const DUPLICATE_POLICY_LABELS = {
  [DUPLICATE_MERGE]: '同源合并为一个编号',
  [DUPLICATE_PER_ENTRY]: '每个引用片段一个编号',
  [DUPLICATE_MERGE_ANNOTATED]: '合并编号并标注引用次数',
};

const MARKER_RE = /\[(\d+)\]/g;
const MAX_SAFE_RANK = Number.MAX_SAFE_INTEGER;

function cmpCodeUnit(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// 来源判定键：有来源 URL 按 trim 后的来源归一；无来源的片段各自成组，
// 避免把「都没有 source」的不同片段错误合并。
export function citationSourceKey(entry) {
  const s = entry?.source == null ? '' : String(entry.source).trim();
  return s ? `src:${s}` : `id:${entry?.id ?? ''}`;
}

// 检索表归一：补齐检索时分配的临时编号（缺省按数组位置 1..N）与截断摘要。
// 输入兼容既有 chunk 形状 { id, source, text } 以及带 oldIndex/score 的检索结果。
export function retrievalTable(chunks) {
  return (Array.isArray(chunks) ? chunks : []).map((c, i) => {
    const text = c?.text ?? '';
    return {
      ...c,
      id: c?.id ?? `chunk:${i}`,
      oldIndex: Number.isInteger(c?.oldIndex) ? c.oldIndex : i + 1,
      source: c?.source ?? null,
      snippet: c?.snippet ?? String(text).slice(0, 40),
    };
  });
}

// 错位比例 δ = 1 - M/N：检索分配 N 个编号，生成实际引用 M 个片段。
// N=0（没有检索编号）时定义为 0；M 被夹到 [0,N] 以容错。
export function mismatchRatio(N, M) {
  const n = Math.max(0, Number(N) || 0);
  if (n === 0) return 0;
  const m = Math.min(n, Math.max(0, Number(M) || 0));
  return (n - m) / n;
}

// 依据 δ 给出重编号决策。流水线默认 force=true（成稿后总是重编号，
// 成本 O(标记数+片段数) 且能保证一致性）；threshold 用于批量监控/
// 门禁：δ >= threshold 时 ratioHit。默认阈值 0，即只要 M<N 就触发。
export function renumberDecision({ N, M, threshold = DEFAULT_RENUMBER_RATIO_THRESHOLD, force = true } = {}) {
  const ratio = mismatchRatio(N, M);
  return {
    timing: NUMBERING_TIMING,
    ratio,
    threshold,
    ratioHit: ratio >= threshold,
    renumber: force || ratio >= threshold,
  };
}

// 扫描成稿里的全部 [数字] 标记，保留位置（用于出现顺序与单遍改写）。
export function scanMarkers(answer) {
  const text = String(answer ?? '');
  const out = [];
  for (const m of text.matchAll(MARKER_RE)) {
    out.push({ old: Number(m[1]), pos: m.index ?? 0, raw: m[0] });
  }
  return out;
}

function validateOptions({ order, duplicates, sourceOrder }) {
  if (![ORDER_OCCURRENCE, ORDER_SOURCE].includes(order)) {
    throw new Error(`未知编号顺序 order=${String(order)}，可选：${ORDER_OCCURRENCE} | ${ORDER_SOURCE}`);
  }
  if (![DUPLICATE_MERGE, DUPLICATE_PER_ENTRY, DUPLICATE_MERGE_ANNOTATED].includes(duplicates)) {
    throw new Error(`未知重复来源策略 duplicates=${String(duplicates)}，可选：${DUPLICATE_MERGE} | ${DUPLICATE_PER_ENTRY} | ${DUPLICATE_MERGE_ANNOTATED}`);
  }
  if (sourceOrder != null && !Array.isArray(sourceOrder)) {
    throw new Error('sourceOrder 必须是来源字符串数组');
  }
}

function buildSourceRank(sourceOrder) {
  const rank = new Map();
  if (!Array.isArray(sourceOrder)) return rank;
  sourceOrder.forEach((raw, i) => {
    const key = citationSourceKey({ source: raw });
    if (!rank.has(key)) rank.set(key, i);
  });
  return rank;
}

function compareUnits(a, b, order, sourceRank) {
  if (order === ORDER_OCCURRENCE) {
    return a.firstPos - b.firstPos
      || a.olds[0] - b.olds[0]
      || cmpCodeUnit(a.unitKey, b.unitKey);
  }
  // 来源顺序：显式 sourceOrder 优先；否则按来源键的码元顺序（跨环境稳定）。
  const ra = sourceRank.has(a.sourceKey) ? sourceRank.get(a.sourceKey) : MAX_SAFE_RANK;
  const rb = sourceRank.has(b.sourceKey) ? sourceRank.get(b.sourceKey) : MAX_SAFE_RANK;
  return ra - rb
    || cmpCodeUnit(a.sourceKey, b.sourceKey)
    || a.olds[0] - b.olds[0]
    || cmpCodeUnit(a.unitKey, b.unitKey);
}

// 审计当前成稿与检索编号表的对齐情况：不修改任何内容，只报 δ 与错位信号。
export function auditAlignment(answer, retrieved, options = {}) {
  const threshold = options.threshold ?? DEFAULT_RENUMBER_RATIO_THRESHOLD;
  const table = retrievalTable(retrieved);
  const byOld = new Map();
  for (const e of table) {
    if (!byOld.has(e.oldIndex)) byOld.set(e.oldIndex, e);
  }
  const occurrences = scanMarkers(answer);

  const usedOld = [];
  const seen = new Set();
  for (const o of occurrences) {
    if (!seen.has(o.old)) {
      seen.add(o.old);
      usedOld.push(o.old);
    }
  }
  const invalidMarkers = usedOld.filter((k) => !byOld.has(k)).sort((a, b) => a - b);
  const citedOld = usedOld.filter((k) => byOld.has(k));
  const citedSet = new Set(citedOld);
  const staleOldNumbers = table.map((e) => e.oldIndex).filter((k) => !citedSet.has(k)).sort((a, b) => a - b);

  const N = table.length;
  const M = citedOld.length;
  const decision = renumberDecision({ N, M, threshold });
  return {
    N,
    M,
    markerOccurrences: occurrences.length,
    usedOldNumbers: usedOld.slice(),
    invalidMarkers,
    staleOldNumbers,
    mismatchRatio: decision.ratio,
    drift: staleOldNumbers.length > 0 || invalidMarkers.length > 0,
    timing: decision.timing,
    threshold: decision.threshold,
    ratioHit: decision.ratioHit,
    shouldRenumber: decision.renumber,
  };
}

// 核心：生成后重编号。返回 { answer, citations, mapping, stats }。
//   answer     —— 标记已改写为新连续编号的成稿（未知旧标记原样保留）
//   citations  —— 与新编号 1..K 严格同序的来源列表（可直接喂给既有 linkify）
//   mapping    —— { [oldIndex]: newIndex }，JSON 可序列化、两次渲染一致
//   stats      —— N/M/δ/各类计数与所采用策略
export function renumberCitations(answer, retrieved, options = {}) {
  const order = options.order ?? DEFAULT_ORDER;
  const duplicates = options.duplicates ?? DEFAULT_DUPLICATE_POLICY;
  validateOptions({ order, duplicates, sourceOrder: options.sourceOrder });

  const text = String(answer ?? '');
  const table = retrievalTable(retrieved);
  const N = table.length;
  const byOld = new Map();
  for (const e of table) {
    if (!byOld.has(e.oldIndex)) byOld.set(e.oldIndex, e);
  }
  const sourceRank = buildSourceRank(options.sourceOrder);

  const occurrences = scanMarkers(text);
  const usedOld = [];
  const usedSeen = new Set();
  for (const o of occurrences) {
    if (!usedSeen.has(o.old)) {
      usedSeen.add(o.old);
      usedOld.push(o.old);
    }
  }

  // 实际被引用的检索片段（M 的口径：不同的、能在检索表里找到的旧编号）。
  const citedOld = [];
  const invalidMarkers = [];
  for (const old of usedOld) {
    if (byOld.has(old)) citedOld.push(old);
    else invalidMarkers.push(old);
  }
  invalidMarkers.sort((a, b) => a - b);
  const citedSet = new Set(citedOld);
  const M = citedOld.length;
  const staleOldNumbers = table.map((e) => e.oldIndex).filter((k) => !citedSet.has(k)).sort((a, b) => a - b);

  // 统计每个旧编号在正文中的出现位置/次数。
  const posByOld = new Map(); // old -> { firstPos, count }
  for (const o of occurrences) {
    if (!byOld.has(o.old)) continue;
    const stat = posByOld.get(o.old) ?? { firstPos: o.pos, count: 0 };
    stat.firstPos = Math.min(stat.firstPos, o.pos);
    stat.count += 1;
    posByOld.set(o.old, stat);
  }

  // 构造编号单元：perEntry 以「被引片段」为单元；两种 merge 以「来源」为单元。
  const units = [];
  if (duplicates === DUPLICATE_PER_ENTRY) {
    for (const old of citedOld) {
      const e = byOld.get(old);
      const pos = posByOld.get(old);
      units.push({
        unitKey: `entry:${e.id}`,
        kind: 'entry',
        sourceKey: citationSourceKey(e),
        source: e.source ?? null,
        title: e.title ?? null,
        snippet: e.snippet ?? '',
        score: e.score ?? null,
        entryIds: [e.id],
        olds: [old],
        firstPos: pos.firstPos,
        occurrenceCount: pos.count,
      });
    }
  } else {
    const groups = new Map(); // sourceKey -> unit
    for (const old of citedOld) {
      const e = byOld.get(old);
      const key = citationSourceKey(e);
      let g = groups.get(key);
      if (!g) {
        g = {
          unitKey: `source:${key}`,
          kind: 'source',
          sourceKey: key,
          source: e.source ?? null,
          title: e.title ?? null,
          snippet: e.snippet ?? '',
          score: e.score ?? null,
          entryIds: [],
          olds: [],
          firstPos: Infinity,
          occurrenceCount: 0,
        };
        groups.set(key, g);
        units.push(g);
      }
      if (!g.entryIds.includes(e.id)) g.entryIds.push(e.id);
      g.olds.push(old);
      const pos = posByOld.get(old);
      g.firstPos = Math.min(g.firstPos, pos.firstPos);
      g.occurrenceCount += pos.count;
      // 代表摘要/标题取该组中最早被引用的片段，保证确定性。
      if (pos.firstPos < g.repPos) {
        g.repPos = pos.firstPos;
        g.snippet = e.snippet ?? '';
        g.title = e.title ?? null;
        g.source = e.source ?? g.source;
        g.score = e.score ?? g.score;
      }
    }
    for (const g of units) delete g.repPos;
  }

  // 编号顺序与列表顺序的唯一来源：排序后逐个赋连续编号。
  units.sort((a, b) => compareUnits(a, b, order, sourceRank));
  const oldToNew = new Map();
  const mapping = {};
  const citations = units.map((u, i) => {
    const index = i + 1;
    u.number = index;
    for (const old of u.olds) {
      oldToNew.set(old, index);
      mapping[old] = index;
    }
    return {
      index,
      kind: u.kind,
      id: u.entryIds[0],
      ids: u.entryIds.slice(),
      oldIndices: u.olds.slice(),
      source: u.source,
      sourceKey: u.sourceKey,
      title: u.title,
      snippet: u.snippet,
      citeCount: u.occurrenceCount, // 正文里指向该单元的标记出现次数（引用次数）
      entryCount: u.entryIds.length,
      score: u.score,
    };
  });

  // 单遍替换：replace 回调只扫描原串，新插入的 [n] 不会被二次改写。
  const rewrittenAnswer = text.replace(MARKER_RE, (all, digits) => {
    const old = Number(digits);
    const next = oldToNew.get(old);
    return next === undefined ? all : `[${next}]`;
  });

  const validOccurrences = occurrences.filter((o) => byOld.has(o.old)).length;
  return {
    answer: rewrittenAnswer,
    citations,
    mapping,
    stats: {
      timing: NUMBERING_TIMING,
      order,
      duplicates,
      N,
      M,
      K: citations.length,
      markerOccurrences: occurrences.length,
      validMarkerOccurrences: validOccurrences,
      distinctUsedOld: usedOld.length,
      invalidMarkers,
      staleOldNumbers,
      mismatchRatio: mismatchRatio(N, M),
    },
  };
}

// 别名：题面语境里常说「重排/重新编号」。
export const renumberAnswer = renumberCitations;
export const renumber = renumberCitations;

// 校验「正文标记 <-> 来源列表」是否严格一一对应。
// 对重编号产物应返回 ok:true；保留的未知旧标记会以 marker_without_citation 报出。
export function assertCitationConsistency(answer, citations) {
  const errors = [];
  const list = Array.isArray(citations) ? citations : [];
  const byIndex = new Map();
  list.forEach((c, i) => {
    const idx = c.index ?? i + 1;
    if (byIndex.has(idx)) errors.push({ code: 'duplicate_index', index: idx });
    byIndex.set(idx, c);
    if (idx !== i + 1) errors.push({ code: 'index_not_contiguous', expected: i + 1, actual: idx });
  });
  const markers = scanMarkers(answer).map((o) => o.old);
  const referenced = new Set(markers);
  for (const n of [...new Set(markers)].sort((a, b) => a - b)) {
    if (!byIndex.has(n)) errors.push({ code: 'marker_without_citation', marker: n });
  }
  for (const idx of byIndex.keys()) {
    if (!referenced.has(idx)) errors.push({ code: 'citation_not_referenced', index: idx });
  }
  return { ok: errors.length === 0, errors };
}

// 来源列表的重复率：(行数 - 不同来源数) / 行数。
// merge / mergeAnnotated 恒为 0；perEntry 在同一来源被多个片段引用时 > 0。
export function listDuplicationRate(citations) {
  const list = Array.isArray(citations) ? citations : [];
  if (list.length === 0) return 0;
  const keys = new Set(list.map((c) => citationSourceKey(c)));
  return (list.length - keys.size) / list.length;
}

export function countUniqueSources(citations) {
  return new Set((Array.isArray(citations) ? citations : []).map((c) => citationSourceKey(c))).size;
}

// 正文可读性评分（0..1，越高越易读）。口径完全透明、纯函数：
//   monotonicity        0.45 —— 各编号首次出现的顺序是否就是 1..K 递增
//                              （逆序对占比折算；出现顺序模式恒为 1）
//   sourceAlignment     0.35 —— 编号与来源的一一对应程度 = 不同来源数/编号数
//                              （同源被拆成多个编号时下降）
//   adjacencySmoothness 0.20 —— 相邻标记是「同号重复」或「+1 自然前进」的比例
export function bodyReadability(answer, citations) {
  const list = Array.isArray(citations) ? citations : [];
  const K = list.length;
  if (K === 0) return 1; // 没有引用标记时不扣可读性
  const validIndices = new Set(list.map((c, i) => c.index ?? i + 1));
  const seq = scanMarkers(answer).map((o) => o.old).filter((n) => validIndices.has(n));

  const firstSeq = [];
  const seen = new Set();
  for (const n of seq) {
    if (!seen.has(n)) {
      seen.add(n);
      firstSeq.push(n);
    }
  }
  let inversions = 0;
  for (let i = 0; i < firstSeq.length; i++) {
    for (let j = i + 1; j < firstSeq.length; j++) {
      if (firstSeq[i] > firstSeq[j]) inversions += 1;
    }
  }
  const maxInv = (firstSeq.length * (firstSeq.length - 1)) / 2;
  const monotonicity = maxInv === 0 ? 1 : 1 - inversions / maxInv;

  const sourceAlignment = countUniqueSources(list) / K;

  let smooth = 1;
  if (seq.length >= 2) {
    let good = 0;
    for (let i = 1; i < seq.length; i++) {
      const d = seq[i] - seq[i - 1];
      if (d === 0 || d === 1) good += 1;
    }
    smooth = good / (seq.length - 1);
  }
  return 0.45 * monotonicity + 0.35 * sourceAlignment + 0.2 * smooth;
}

// 把来源列表渲染成 Markdown 有序列表；annotateCount=true 时在每条后标注
// 「（引用 n 次）」——mergeAnnotated 策略的可见化。
export function renderSourceList(citations, { annotateCount = false } = {}) {
  return (Array.isArray(citations) ? citations : []).map((c, i) => {
    const n = c.index ?? i + 1;
    const label = c.title || c.source || `片段 ${c.id ?? n}`;
    const link = c.source ? `[${label}](${c.source})` : String(label);
    const count = annotateCount && Number.isFinite(c.citeCount) ? `（引用 ${c.citeCount} 次）` : '';
    return `${n}. ${link}${count}`;
  }).join('\n');
}

const ANNOTATED_TIE_PRIORITY = {
  [DUPLICATE_MERGE_ANNOTATED]: 0,
  [DUPLICATE_MERGE]: 1,
  [DUPLICATE_PER_ENTRY]: 2,
};

// 三种重复来源策略各算一次「列表重复率 + 正文可读性」，并按两项排序：
// 先比列表重复率（升序，冗余越少越好），再比可读性（降序）；
// 前两项完全相同（merge 与 mergeAnnotated 正文映射一致）时，
// 以「是否保留引用次数标注」这一第三属性确定性破平。
export function compareDuplicatePolicies(answer, retrieved, options = {}) {
  const order = options.order ?? DEFAULT_ORDER;
  const policies = options.policies ?? [DUPLICATE_MERGE, DUPLICATE_PER_ENTRY, DUPLICATE_MERGE_ANNOTATED];
  const rows = policies.map((policy, i) => {
    const r = renumberCitations(answer, retrieved, { ...options, order, duplicates: policy });
    return {
      policy,
      label: DUPLICATE_POLICY_LABELS[policy] ?? policy,
      order,
      listRows: r.citations.length,
      uniqueSources: countUniqueSources(r.citations),
      listDuplicationRate: listDuplicationRate(r.citations),
      readabilityScore: bodyReadability(r.answer, r.citations),
      annotated: policy === DUPLICATE_MERGE_ANNOTATED,
      result: r,
      _i: i,
    };
  });
  const ranking = rankDuplicatePolicies(rows);
  return { order, rows: rows.map(({ result, ...row }) => row), ranking, selected: ranking[0]?.policy ?? null };
}

// 按 (重复率升序, 可读性降序, 标注优先, 原始顺序) 稳定排名。
export function rankDuplicatePolicies(rows) {
  return rows
    .map((r, i) => ({ ...r, _i: r._i ?? i }))
    .sort((a, b) =>
      a.listDuplicationRate - b.listDuplicationRate
      || b.readabilityScore - a.readabilityScore
      || (ANNOTATED_TIE_PRIORITY[a.policy] ?? 9) - (ANNOTATED_TIE_PRIORITY[b.policy] ?? 9)
      || a._i - b._i)
    .map((r, rank) => ({ ...r, rank: rank + 1 }));
}

// 可选的加权综合分（敏感度分析用）：两项都归一为「越高越好」。
export function policyOverallScore(row, { dupWeight = 0.5, readWeight = 0.5 } = {}) {
  return dupWeight * (1 - row.listDuplicationRate) + readWeight * row.readabilityScore;
}

// 一步到位：审计错位 -> 三种策略对照排名 -> 返回默认策略的重编号结果与列表 Markdown。
export function resolveCitationAnswer(answer, retrieved, options = {}) {
  const audit = auditAlignment(answer, retrieved, options);
  const comparison = compareDuplicatePolicies(answer, retrieved, options);
  const policy = options.duplicates ?? comparison.selected ?? DEFAULT_DUPLICATE_POLICY;
  const order = options.order ?? DEFAULT_ORDER;
  const result = renumberCitations(answer, retrieved, { ...options, order, duplicates: policy });
  return {
    audit,
    comparison,
    selectedPolicy: comparison.selected,
    policy,
    order,
    result,
    sourceListMarkdown: renderSourceList(result.citations, { annotateCount: policy === DUPLICATE_MERGE_ANNOTATED }),
  };
}
