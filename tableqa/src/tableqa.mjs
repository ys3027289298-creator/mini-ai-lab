
// 表格问答：表头解析、单元格定位、聚合、空值处理
export function parseTable(rows) {
  if (!Array.isArray(rows) || !rows.length) return { headers: [], body: [] };
  const [head, ...body] = rows;
  return { headers: head.map((h) => String(h ?? '').trim()), body };
}

// 列查找：按列名找索引，大小写与空白不敏感
export function findColumn(headers, name) {
  const want = String(name ?? '').trim().toLowerCase();
  // 表头可能带空白，两边都要 trim 了再比
  const i = headers.findIndex((h) => String(h).trim().toLowerCase() === want);
  return i < 0 ? { ok: false, index: -1 } : { ok: true, index: i };
}

// 聚合：求和要跳过空值与非数字，不能把它们当零
export function sumColumn(table, name) {
  const c = findColumn(table.headers, name);
  if (!c.ok) return { ok: false, reason: 'no_column' };
  let sum = 0, used = 0, skipped = 0;
  for (const r of table.body) {
    const v = Number(r[c.index]);
    if (r[c.index] === '' || r[c.index] === null || r[c.index] === undefined || Number.isNaN(v)) { skipped++; continue; }
    sum += v; used++;
  }
  return { ok: true, sum, used, skipped };
}

// 条件筛选：找出满足某列等于某值的行
export function where(table, name, value) {
  const c = findColumn(table.headers, name);
  if (!c.ok) return [];
  return table.body.filter((r) => String(r[c.index]).trim() === String(value).trim());
}
