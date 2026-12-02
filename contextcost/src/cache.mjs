//
// 前缀缓存：布局规则、确定性缓存模拟、盈亏平衡
//

import { blockCost } from './budget.mjs';

// 块角色：不变的放最前面组成缓存前缀，可变的放最后
// 前缀必须逐块完全一致，任何一块变化都会让该块之后的缓存全部失效
export const INVARIANT_KINDS = new Set(['system', 'knowledge']);

export function arrangeBlocks(blocks) {
  const invariant = [], variable = [];
  for (const b of blocks) (INVARIANT_KINDS.has(b.kind) ? invariant : variable).push(b);
  return { prefix: invariant, variable, arranged: [...invariant, ...variable] };
}

// 盈亏平衡：写入多付 writeSurcharge（相对基准价的比例），命中按 readFactor 计价
// 写一次、命中 h 次的成本：(1+w) + h*r ；不缓存：1 + h
// 平衡条件 h >= w / (1 - r)，向上取整为最少命中次数
export function breakEvenHits(writeSurcharge, readFactor) {
  if (readFactor >= 1) return Infinity;
  return Math.max(1, Math.ceil(writeSurcharge / (1 - readFactor)));
}

// 固定知识片段是否值得进前缀：复用请求数要覆盖「写入 + 平衡命中次数」
export function planPrefix(fragments, reuseCounts, { writeSurcharge = 0.25, readFactor = 0.1 } = {}) {
  const be = breakEvenHits(writeSurcharge, readFactor);
  return fragments.map((f, i) => {
    const reuse = reuseCounts[i] ?? 0;
    return {
      id: f.id ?? i,
      tokens: blockCost(f),
      reuse,
      include: reuse >= be + 1, // 1 次写入 + be 次命中
      reason: reuse >= be + 1 ? `reuse ${reuse} >= ${be + 1}` : `reuse ${reuse} < ${be + 1}`,
    };
  });
}

// 确定性前缀缓存模拟器：时间用请求序号，不用墙钟，保证重放一致
// capacity 为最多保留的前缀条数，按最久未用淘汰（LRU，序号即时间戳）
export function createPrefixCache({ ttl = Infinity, capacity = 100 } = {}) {
  const entries = new Map(); // key(块 id 拼接) -> { tokens, bornAt, lastUsedAt }
  let reads = 0, writes = 0, readTokens = 0, writeTokens = 0;

  function keyOf(blocks) {
    // 键必须包含文本：同 id 但内容变化（如系统提示改版）要视为不同前缀
    return blocks.map((b) => `${b.id ?? ''}:${b.text ?? ''}`).join('\\u0001');
  }

  // 返回该请求的缓存计费拆分：cachedRead 命中前缀，write 首次写入，uncached 其余
  function charge(blocks, at) {
    const { prefix, variable } = arrangeBlocks(blocks);
    let cachedTokens = 0, matchedKey = null;

    // 找最长的已存前缀：逐块延长，每一步都查缓存
    let probe = [];
    for (const b of prefix) {
      probe.push(b);
      const k = keyOf(probe);
      const e = entries.get(k);
      if (e && at - e.bornAt <= ttl) {
        cachedTokens += blockCost(b);
        matchedKey = k;
      } else {
        break; // 前缀断裂，后面不可能再命中
      }
    }

    // 写入：把整个不变前缀逐级落缓存（真实系统按最长前缀自动缓存，这里等价建模）
    let wroteTokens = 0;
    probe = [];
    for (const b of prefix) {
      probe.push(b);
      const k = keyOf(probe);
      const existing = entries.get(k);
      if (!existing || at - existing.bornAt > ttl) {
        entries.set(k, { tokens: blockCost(b), bornAt: at, lastUsedAt: at });
        wroteTokens += blockCost(b);
        writes++;
      } else {
        existing.lastUsedAt = at;
      }
    }
    if (matchedKey) {
      reads++;
      readTokens += cachedTokens;
    }

    // LRU 淘汰
    while (entries.size > capacity) {
      const oldest = [...entries.entries()].sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt)[0];
      entries.delete(oldest[0]);
    }

    const variableTokens = variable.reduce((a, b) => a + blockCost(b), 0);
    const prefixTokens = prefix.reduce((a, b) => a + blockCost(b), 0);
    return {
      cachedReadTokens: cachedTokens,
      cacheWriteTokens: wroteTokens,
      uncachedInputTokens: prefixTokens - cachedTokens - wroteTokens + variableTokens,
      variableTokens,
      prefixTokens,
      hit: cachedTokens > 0,
    };
  }

  return {
    charge,
    stats: () => ({ entries: entries.size, reads, writes, readTokens, writeTokens }),
  };
}

// 缓存计费：三段价格显式给出，避免把折扣藏在魔法数字里
export function cacheAwareCost(split, price) {
  const inCost =
    split.uncachedInputTokens * (price.input ?? 0) +
    split.cachedReadTokens * (price.cacheRead ?? 0) +
    split.cacheWriteTokens * (price.cacheWrite ?? price.input ?? 0);
  return {
    inputCost: inCost,
    detail: {
      uncached: split.uncachedInputTokens,
      cachedRead: split.cachedReadTokens,
      cacheWrite: split.cacheWriteTokens,
    },
  };
}
