
// 表格问答：表头解析、单元格定位、聚合、空值处理
//
// 取数的几条硬规矩（对外披露被审计抓回来后补的）：
// - 合并表头先按行列跨度展开，再拿展开后的列名匹配；展开后列数 = 展开前跨度之和
// - 同名列靠位置（第几列）或分组表头消歧；有歧义就报错，不默认取第一列
// - 单元格自带单位按自身换算，没有的按表头单位；括号先转成负号
// - 小计行要「其他列空」且「在明细末尾」两个条件都满足才过滤
// - 全是纯函数：同一张表查两次给同一个数

const SEP = ' / ';
const UNITS = { 亿元: 1e8, 千元: 1e3, 万元: 1e4, 元: 1, 亿: 1e8, 万: 1e4 };
const UNIT_RE = /(亿元|千元|万元|元|亿|万)/;
const CELL_UNIT_RE = /(亿元|千元|万元|元|亿|万)\s*$/;
const LABEL_RE = /^(小计|合计|总计|subtotal|total)$/i;
const BRACKET_RE = /^[（(][^（()）]*[)）]$/;

// 表头与表体分离。只适用于单行、无合并的表头；合并表头走 readTable
export function parseTable(rows) {
  if (!Array.isArray(rows) || !rows.length) return { headers: [], body: [] };
  const [head, ...body] = rows;
  return { headers: head.map((h) => String(h ?? '').trim()), body };
}

function specOf(cell) {
  if (cell && typeof cell === 'object') {
    return {
      text: String(cell.text ?? cell.value ?? '').trim(),
      rowspan: Math.max(1, Math.trunc(Number(cell.rowspan) || 1)),
      colspan: Math.max(1, Math.trunc(Number(cell.colspan) || 1)),
    };
  }
  return { text: String(cell ?? '').trim(), rowspan: 1, colspan: 1 };
}

// 一行表头横向跨度之和；一行的展开列数要等于它加继承来的格子
export function spanTotal(cells) {
  return (cells ?? []).reduce((a, c) => a + specOf(c).colspan, 0);
}

// 合并表头展开：跨行/跨列的单元格把文本铺满自己覆盖的每一格
// 一行有两种写法，逐个判断：
// - 锚点式：只给合并区左上角的格子（如 [{text:'收入',colspan:2},{text:'成本',colspan:2}]），宽度=跨度之和
// - 占位式：整行按列给，被合并盖住的格子给空串（如 [{text:'合计',colspan:3},'', '']），宽度=单元格数
export function expandHeader(headerRows) {
  const rows = Array.isArray(headerRows) ? headerRows : [];
  const specs = rows.map((r) => (Array.isArray(r) ? r.map(specOf) : []));

  // 每行的宽度与排布方式：跨度比格子多、且多出来的位置是空串占位 → 占位式
  const layout = specs.map((row) => {
    const compact = row.reduce((a, s) => a + s.colspan, 0);
    const hasEmpty = row.some((s) => s.text === '');
    const positional = compact > row.length && hasEmpty;
    return { compact, positional, width: positional ? row.length : compact };
  });
  const width = Math.max(0, ...layout.map((l) => l.width));

  const text = [];
  const filled = [];
  for (let r = 0; r < specs.length; r++) {
    if (!text[r]) text[r] = [];
    if (!filled[r]) filled[r] = [];
    let cursor = 0;
    specs[r].forEach(({ text: t, rowspan, colspan }, idx) => {
      if (layout[r].positional) cursor = idx;             // 按数组下标定列
      else while (filled[r][cursor]) cursor++;            // 跳过被上方 rowspan 占住的格
      if (cursor >= width) return;
      for (let i = 0; i < rowspan && r + i < specs.length; i++) {
        if (!text[r + i]) text[r + i] = [];
        if (!filled[r + i]) filled[r + i] = [];
        for (let j = 0; j < colspan; j++) {
          if (cursor + j >= width) break;
          if (layout[r].positional && filled[r][cursor + j]) break; // 占位格让位
          text[r + i][cursor + j] = t;
          filled[r + i][cursor + j] = true;
        }
      }
      cursor += layout[r].positional ? 1 : colspan;
    });
  }

  for (let r = 0; r < specs.length; r++) {
    if (!text[r]) text[r] = [];
    for (let c = 0; c < width; c++) if (text[r][c] === undefined) text[r][c] = '';
  }
  const occupied = filled.map((f) => (f ? f.slice(0, width).filter(Boolean).length : 0));

  // 每一列的限定名：路径上重复的合并文本只留一次，避免 收入 / 收入
  const paths = [];
  const units = [];
  for (let c = 0; c < width; c++) {
    const path = [];
    for (let r = 0; r < specs.length; r++) {
      const t = String(text[r][c] ?? '').trim();
      if (t && path[path.length - 1] !== t) path.push(t);
    }
    paths[c] = path;
    // 单位从最靠近数据的那一层表头继承
    let unit = null;
    for (const t of path) {
      const m = UNIT_RE.exec(t);
      if (m) unit = m[1];
    }
    units[c] = unit;
  }

  return {
    columns: paths.map((p) => p.join(SEP)),
    paths,
    units,
    width,
    spans: layout.map((l) => l.compact),
    occupied,
    // 展开后的列数 = 展开前各路跨度的和（每一行都要对齐到同一宽度）
    aligned: specs.length > 0 && occupied.every((n) => n === width),
  };
}

// 读表：展开表头，表体按表头宽度补齐空串
// headerRows 可以是行数，也可以直接给每行的表头（便于把合并信息带进来）
export function readTable(rows, { headerRows = 1 } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const n = Math.max(0, Math.min(headerRows, list.length));
  const head = expandHeader(list.slice(0, n));
  const body = list.slice(n).map((r) => {
    const cells = Array.from(r ?? []).map((x) =>
      (x && typeof x === 'object') ? String(x.text ?? x.value ?? '').trim() : x);
    while (cells.length < head.width) cells.push('');
    return cells;
  });
  return {
    headers: head.columns,
    paths: head.paths,
    units: head.units,
    body,
    width: head.width,
    headerRows: n,
    spans: head.spans,
    aligned: head.aligned,
  };
}

function normText(x) {
  return String(x ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

// 表头里的「（万元）」这类单位限定不参与列名比较：问「金额」也能对上「金额（万元）」
// 括号可能在段中间（「金额（万元） / 收入」），所以不能只锚定末尾
function stripUnit(text) {
  return String(text ?? '').replace(/[（(][^()（）]*[)）]/g, (m) => (UNIT_RE.test(m) ? '' : m)).trim();
}

function segmentsOf(header) {
  return String(header ?? '').split('/').map((s) => normText(stripUnit(s))).filter(Boolean);
}

// 从任意文本里认单位，返回 { unit, factor }
export function unitOf(text) {
  const m = UNIT_RE.exec(String(text ?? ''));
  if (!m) return null;
  return { unit: m[1], factor: UNITS[m[1]] };
}

// 列查找：默认按限定名匹配；同名多列时报歧义
// - group：附加分组表头（如「本期」「去年同期」），一起参与匹配
// - occurrence：同名时按位置取第几列（0 起）
export function findColumn(headers, name, { group, occurrence } = {}) {
  const target = normText(name);
  if (!target) return { ok: false, index: -1, reason: 'no_column' };
  const g = group === undefined ? null : normText(group);
  const hits = [];
  let bestRank = -1;

  (headers ?? []).forEach((h, index) => {
    const segs = segmentsOf(h);
    const full = segs.join(' / ');
    let rank = -1;
    if (full === target) rank = 3;
    else if (g !== null && segs.includes(g) && segs.includes(target)) rank = 2;
    else if (segs[segs.length - 1] === target) rank = 1;
    if (rank > bestRank) { bestRank = rank; hits.length = 0; }
    if (rank >= 0 && rank === bestRank) hits.push(index);
  });

  if (!hits.length) return { ok: false, index: -1, reason: 'no_column' };
  if (occurrence !== undefined) {
    const pick = hits[occurrence];
    return pick === undefined
      ? { ok: false, index: -1, reason: 'no_occurrence', candidates: hits }
      : { ok: true, index: pick, name: headers[pick] };
  }
  if (hits.length > 1) {
    return { ok: false, index: -1, reason: 'ambiguous', candidates: hits.map((i) => headers[i]) };
  }
  return { ok: true, index: hits[0], name: headers[hits[0]] };
}

// 单元格取值：括号负数、千分位、自带单位、表头单位
export function cellValue(raw, { headerUnit } = {}) {
  if (raw === null || raw === undefined) return { ok: false, reason: 'empty' };
  let s = String(raw).trim();
  if (!s) return { ok: false, reason: 'empty' };

  // 先认单位后缀，再剥括号：「(2)万元」单位和括号都在数字两侧
  // 注意「万美元」这类复合后缀要整体认，不能把「元」当成「1 美元」的尾巴
  let cellUnit = null;
  const um = CELL_UNIT_RE.exec(s);
  if (um) {
    cellUnit = um[1];
    s = s.slice(0, um.index).trim();
  }

  // （1,200）在报表里就是 -1,200；全角半角括号都认
  let neg = false;
  if (BRACKET_RE.test(s)) {
    neg = true;
    s = s.slice(1, -1).trim();
  }

  s = s.replace(/[,，\s￥¥$]/g, '').replace(/^[−–—－]/, '-');
  if (!/^[-+]?\d+(\.\d+)?$/.test(s)) return { ok: false, reason: 'nan', raw: String(raw) };
  const n = Number(s);
  if (!Number.isFinite(n)) return { ok: false, reason: 'nan', raw: String(raw) };

  // 混合单位不能直接相加：先按各自单位换算到基本单位
  const known = cellUnit !== null && UNITS[cellUnit] !== undefined;
  const factor = known ? UNITS[cellUnit] : headerUnit ? UNITS[headerUnit] : 1;
  return {
    ok: true,
    value: (neg ? -n : n) * factor,
    unit: known ? cellUnit : headerUnit ?? null,
    absolute: known,
  };
}

function isEmptyCell(v) {
  return v === null || v === undefined || String(v).trim() === '';
}

function widthOf(table) {
  if (table?.width) return table.width;
  const hs = table?.headers?.length ?? 0;
  const bs = Math.max(0, ...(table?.body ?? []).map((r) => (Array.isArray(r) ? r.length : 0)));
  return Math.max(hs, bs);
}

// 小计/合计识别：除关键列、被求和的数值列、本来就允许空的备注列外，其余列全空，
// 且位于明细末尾——两个条件都满足才算。
// 注意「其他列」不含关键列与数值列本身，否则两列的小表里每一行都「空」，全被误杀。
export function classifySubtotals(body, { keyIndex = 0, optionalEmpty = [], valueIndexes = [] } = {}) {
  const rows = Array.isArray(body) ? body : [];
  const width = Math.max(0, ...rows.map((r) => (Array.isArray(r) ? r.length : 0)));
  const skip = new Set([keyIndex, ...valueIndexes]);
  const optional = new Set(optionalEmpty);
  // 没有可判断的「其他列」时不能靠稀疏性识别，只能靠小计文案
  const hasOthers = Array.from({ length: width }, (_, c) => c).some((c) => !skip.has(c) && !optional.has(c));

  const isSparse = (i) => {
    if (!hasOthers) return false;
    const r = rows[i] ?? [];
    for (let c = 0; c < width; c++) {
      if (skip.has(c) || optional.has(c)) continue;
      if (!isEmptyCell(r[c])) return false;
    }
    return true;
  };
  const isLabel = (i) => LABEL_RE.test(String((rows[i] ?? [])[keyIndex] ?? '').trim());
  const isBlank = (i) => {
    const r = rows[i] ?? [];
    for (let c = 0; c < width; c++) if (!isEmptyCell(r[c])) return false;
    return true;
  };

  // 从末尾往上找连续的「小计带」，碰到正常明细行就停
  // 注意：尾部整行空白不参与划界（尾部空行不该把上面的明细也划进小计带）
  let tailStart = rows.length;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (isBlank(i)) continue; // 尾部空行不改变小计带起点
    if (isSparse(i) || isLabel(i)) tailStart = i;
    else break;
  }

  const subtotal = [];
  const blank = [];
  const keptSparse = [];
  for (let i = 0; i < rows.length; i++) {
    if (isBlank(i)) { blank.push(i); continue; }
    const candidate = isSparse(i) || isLabel(i);
    // 两个条件都满足才判小计：其他列空 / 带小计文案 + 落在明细末尾
    if (candidate && i >= tailStart) subtotal.push(i);
    // 明细行本来就空着的备注列不该被误伤，留在 keptSparse 里方便核对
    else if (isSparse(i)) keptSparse.push(i);
  }
  return { subtotal, blank, keptSparse, tailStart };
}

// 聚合：跳过空值与非数字；默认跳过小计行（财务报表里小计混在明细中，直接加会加两遍）
// 确实需要连小计一起加时显式传 skipSubtotal: false
export function sumColumn(table, name, opts = {}) {
  const {
    group, occurrence, skipSubtotal = true, keyIndex = 0, optionalEmpty = [],
  } = opts;
  const c = findColumn(table?.headers ?? [], name, { group, occurrence });
  if (!c.ok) return { ok: false, reason: c.reason, candidates: c.candidates };

  const headerUnit = table?.units?.[c.index] ?? unitOf(c.name)?.unit ?? null;
  const skip = new Set();
  if (skipSubtotal) {
    // 表对象可能没带宽度/列数信息，按表头和表体的实际宽度算
    const cls = classifySubtotals(table?.body ?? [], {
      keyIndex, optionalEmpty, valueIndexes: [c.index], width: widthOf(table),
    });
    for (const i of cls.subtotal) skip.add(i);
    for (const i of cls.blank) skip.add(i);
  }

  let sum = 0;
  let used = 0;
  let skipped = 0;
  let nonNumeric = 0;
  (table?.body ?? []).forEach((r, i) => {
    if (skip.has(i)) { skipped++; return; }
    const cell = r?.[c.index];
    const v = isEmptyCell(cell) ? { ok: false, reason: 'empty' } : cellValue(cell, { headerUnit });
    if (!v.ok) { skipped++; nonNumeric++; return; }
    sum += v.value;
    used++;
  });

  return {
    ok: true,
    sum,
    unit: '元', // 已统一换算到基本单位
    headerUnit,
    used,
    skipped,
    nonNumeric,
    column: c.index,
    columnName: c.name,
  };
}

// 条件筛选：找出满足某列等于某值的行
export function where(table, name, value) {
  const c = findColumn(table.headers, name);
  if (!c.ok) return [];
  return table.body.filter((r) => String(r[c.index]).trim() === String(value).trim());
}

// —— 策略取舍：准确率 × 人力投入 ——
// 三种做法：自动识别（本模块）、结构化解析（读取层直接带跨度）、人工标注列
// 三个维度的误差各自必须 ≤ maxError

export const DIMENSIONS = ['merge', 'unit', 'subtotal'];

export function meetsGuardrail(rates, { maxError = 0.2 } = {}) {
  return DIMENSIONS.every((d) => (rates?.[d] ?? 1) <= maxError);
}

function sameList(a, b) {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}
function nearly(a, b) {
  return Number.isFinite(Number(a)) && Number.isFinite(Number(b))
    && Math.abs(Number(a) - Number(b)) <= 1e-9 * Math.max(1, Math.abs(Number(b)));
}

// 跑一批有标注的用例，按维度算误差率
// case: { table, query, opts?, expected: { headers, sum, used } }
// run: (table, query, opts) => { ok, headers, sum, used }
export function evaluateStrategy({ name, effort, cases, run }) {
  const list = cases ?? [];
  const n = Math.max(1, list.length);
  const wrong = { merge: 0, unit: 0, subtotal: 0 };
  let pass = 0;
  for (const c of list) {
    const got = run(c.table, c.query, c.opts ?? {});
    const mergeOk = Boolean(got?.ok) && sameList(got.headers, c.expected.headers);
    const unitOk = Boolean(got?.ok) && nearly(got.sum, c.expected.sum);
    const subtotalOk = Boolean(got?.ok) && got.used === c.expected.used;
    if (!mergeOk) wrong.merge++;
    if (!unitOk) wrong.unit++;
    if (!subtotalOk) wrong.subtotal++;
    if (mergeOk && unitOk && subtotalOk) pass++;
  }
  const rates = {
    merge: wrong.merge / n,
    unit: wrong.unit / n,
    subtotal: wrong.subtotal / n,
  };
  return { name, effort, accuracy: pass / n, rates, meetsGuardrail: meetsGuardrail(rates) };
}

// 先筛掉没过误差门槛的，再按人力投入从低到高；投入相同取准确率高
export function chooseStrategy(strategies) {
  const ok = (strategies ?? []).filter((s) => meetsGuardrail(s.rates ?? s));
  if (!ok.length) return { ok: false, reason: 'no_strategy_meets_guardrail', ranked: [] };
  const ranked = [...ok].sort((a, b) =>
    (a.effort ?? Infinity) - (b.effort ?? Infinity) || (b.accuracy ?? 0) - (a.accuracy ?? 0));
  return { ok: true, chosen: ranked[0], ranked };
}

// 自动识别方案的默认跑法：展开 + 定位 + 过滤 + 单位归一
export function readAndSum(rowsOrTable, query, opts = {}) {
  const t = Array.isArray(rowsOrTable) ? readTable(rowsOrTable, opts) : rowsOrTable;
  const a = sumColumn(t, query, { skipSubtotal: true, ...opts });
  return { ok: a.ok, headers: t.headers, sum: a.sum, used: a.used, reason: a.reason };
}
