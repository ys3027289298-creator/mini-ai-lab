//
// 上下文成本治理：预算分配、前缀缓存、分级路由与升档
// 纯函数、无随机、无 IO —— 同一输入重放两次必须得到同一估算
//

// ---------------------------------------------------------------------------
// 1. token 估算
// ---------------------------------------------------------------------------
// 复用 tokenize 模块的中英混合口径：中文约 1 token/字，非空白英文约 0.25 token/字。
// 真实分词器上线前，所有估算都带误差包络；calibrate.mjs 用 ±20% 口径做校准。
export function estimateTokens(text) {
  const s = String(text ?? '');
  let tokens = 0;
  for (const ch of s) {
    if (/[一-鿿]/.test(ch)) tokens += 1;
    else if (/\s/.test(ch)) tokens += 0;
    else tokens += 0.25;
  }
  return Math.ceil(tokens);
}

// 每个消息/块的结构化开销（role 标签、分隔符等），固定值保证可重放
export const BLOCK_OVERHEAD = 4;

export function blockCost(block) {
  if (block.cost !== undefined) return block.cost;
  return estimateTokens(block.text ?? '') + BLOCK_OVERHEAD;
}

// ---------------------------------------------------------------------------
// 2. 上下文预算
// ---------------------------------------------------------------------------
// 输入可用额度 = 模型上下文上限 - 最大输出预留 - 系统提示
// （系统提示也是输入的一部分，且占据缓存前缀，必须先扣掉）
export function inputBudget({ contextWindow, maxOutput, systemTokens, margin = 0 } = {}) {
  const usable = contextWindow - maxOutput - systemTokens - margin;
  return {
    contextWindow,
    maxOutput,
    systemTokens,
    margin,
    inputBudget: Math.max(0, usable),
  };
}

// 预算切片：按优先级贪心装入。优先级数字越大越必留。
// 用户问题必留（最高）、命中片段按相关度、历史按指代密度（见 referenceDensity）。
// 同优先级先装成本小的（确定性的 tie-break：成本再相同按原始下标）。
export function fitBlocks(blocks, limit) {
  const ordered = blocks
    .map((b, idx) => ({ block: b, idx, cost: blockCost(b), priority: b.priority ?? 0 }))
    .sort((a, b) => b.priority - a.priority || a.cost - b.cost || a.idx - b.idx);

  const kept = [];
  let used = 0;
  for (const item of ordered) {
    if (used + item.cost <= limit) {
      kept.push(item);
      used += item.cost;
    }
  }
  kept.sort((a, b) => a.idx - b.idx); // 还原原始顺序，保证前缀缓存不被打乱
  const keptIdx = new Set(kept.map((k) => k.idx));
  const dropped = ordered.filter((i) => !keptIdx.has(i.idx)).map((i) => i.block);
  return {
    blocks: kept.map((k) => k.block),
    used,
    limit,
    dropped,
    utilization: limit > 0 ? used / limit : 0,
  };
}

// 历史轮次的「指代密度」：不是按轮数一刀切，而是按这一轮被后续指代的可能性保留。
// 信号：显式指代词（那个/刚才/上面/this/it…）、与当前问题的词面重叠、越近越可能被指代。
const REFERENCE_RE = /(那个|这个|刚才|上面|前面|之前|上面那个|按刚才|this|that|it|the one|above)/gi;

export function referenceDensity(turn, currentQuery, recency = 0) {
  const text = String(turn.text ?? '');
  const refMarkers = (text.match(REFERENCE_RE) ?? []).length;
  const overlap = lexicalOverlap(text, currentQuery);
  // 权重固定、四舍五入到 6 位，避免浮点抖动影响重放
  const raw = 3 * refMarkers + 2 * overlap + 0.1 * recency;
  return Math.round(raw * 1e6) / 1e6;
}

export function lexicalOverlap(a, b) {
  const ta = tokenSet(a), tb = tokenSet(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  return common / Math.min(ta.size, tb.size);
}

function tokenSet(text) {
  // 中文按 2-gram、英文按小写词，口径固定
  const s = String(text ?? '');
  const set = new Set();
  const words = s.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  for (const w of words) set.add(w);
  const cjk = (s.match(/[一-鿿]+/g) ?? []).join('');
  for (let i = 0; i + 2 <= cjk.length; i++) set.add(cjk.slice(i, i + 2));
  return set;
}

// 给历史轮次打分并附加 priority（越近 recency 越大）
export function scoreHistory(history, currentQuery) {
  return history.map((turn, i) => ({
    ...turn,
    priority: turn.priority ?? referenceDensity(turn, currentQuery, i + 1),
  }));
}

// ---------------------------------------------------------------------------
// 3. 两种切片策略对照
// ---------------------------------------------------------------------------
// A. 固定条数：取相关度最高的 K 条 —— 简单，但长短混在一起时占用忽多忽少
export function sliceByCount(chunks, k) {
  return [...chunks]
    .map((c, idx) => ({ c, idx }))
    .sort((a, b) => (b.c.score ?? 0) - (a.c.score ?? 0) || a.idx - b.idx)
    .slice(0, k)
    .sort((a, b) => a.idx - b.idx)
    .map((x) => x.c);
}

// B. token 预算：按相关度顺序装到预算耗尽 —— 精确，但切分时就要计数
export function sliceByBudget(chunks, limit) {
  return fitBlocks(
    chunks.map((c) => ({ ...c, priority: c.score ?? 0 })),
    limit,
  ).blocks;
}

// 评估一次切片的利用率与召回损失（相关度按 gold 分数归一）
export function evaluateSlice(selected, allChunks, limit) {
  const used = selected.reduce((a, c) => a + blockCost(c), 0);
  const totalRel = allChunks.reduce((a, c) => a + (c.score ?? 0), 0);
  const keptRel = selected.reduce((a, c) => a + (c.score ?? 0), 0);
  return {
    utilization: limit > 0 ? used / limit : 0,
    recallLoss: totalRel > 0 ? (totalRel - keptRel) / totalRel : 0,
    count: selected.length,
    used,
  };
}

// 排序选择：召回损失是硬约束（先比），利用率其次。返回两个策略的完整对照。
export function compareSlicers(chunks, { limit, k } = {}) {
  const byCount = sliceByCount(chunks, k);
  const byToken = sliceByBudget(chunks, limit);
  const a = evaluateSlice(byCount, chunks, limit);
  const b = evaluateSlice(byToken, chunks, limit);
  // 主排序键 recallLoss 越小越好；差距在 20% 相对范围内视为打平，再比利用率
  const close = Math.abs(a.recallLoss - b.recallLoss) <= 0.2 * Math.max(a.recallLoss, b.recallLoss, 1e-9);
  const chooseToken = close ? b.utilization >= a.utilization : b.recallLoss < a.recallLoss;
  return {
    fixedCount: { ...a, k },
    tokenBudget: { ...b, limit },
    choice: chooseToken ? 'tokenBudget' : 'fixedCount',
  };
}
