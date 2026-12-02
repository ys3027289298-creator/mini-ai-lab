
// 粒度对照 A：按问题整句做语义缓存。
// 流程最短：归一化 → 向量化 → 余弦 → 阈值判定（+ 用户命名空间硬隔离）。
// 优点：实现简单、覆盖长尾改写；缺点：命中率随字面/语境波动，
// 且只看当前句时会被「语义相近但不是一件事」的问题与多轮指代坑到。
import { sparseVector, sparseCosine } from './vectorize.mjs';
import { resolveContext } from './context.mjs';
import { buildCacheKey } from './policy.mjs';

export function createSentenceCache({ threshold = 0.9, now = () => Date.now(), maxEntries = 10000 } = {}) {
  const entries = [];
  let hits = 0;
  let misses = 0;

  function visible(entry, user) {
    // 全局知识条目（user='*'）对所有用户可见；用户私有条目只对同用户可见（防 A 命中 B）
    return entry.user === '*' || entry.user === user;
  }

  return {
    granularity: 'sentence',
    threshold,
    size: () => entries.length,
    // 播种/写入一条规范问答。text 为入库的规范问法；user 缺省为全局共享
    store({ text, value, answerId = null, groupId = null, user = '*', key = null, meta = {} }) {
      const entry = {
        id: entries.length + 1,
        text: String(text),
        vec: sparseVector(text),
        value,
        answerId,
        groupId,
        user: user ?? '*',
        key: key ?? buildCacheKey({ granularity: 'semantic', user, intent: meta.intent ?? 'unknown', entities: meta.entities ?? [] }),
        at: now(),
        usedAt: now(),
        ...meta,
      };
      entries.push(entry);
      if (entries.length > maxEntries) entries.shift();
      return entry.id;
    },
    // 查询：text 为当前问句；history 非空且 useContext=true 时，向量输入改为
    // 「最近几轮上下文摘要 + 当前句 + 消解实体」的增广文本（多轮入键的向量侧）。
    lookup({ text, history = [], user = '*', useContext = false } = {}) {
      const ctx = useContext ? resolveContext(history, text) : null;
      const queryText = ctx ? ctx.contextText : text;
      const qvec = sparseVector(queryText);
      let best = null;
      for (const e of entries) {
        if (!visible(e, user)) continue;
        const score = sparseCosine(qvec, e.vec);
        if (score >= threshold && (!best || score > best.score)) best = { entry: e, score };
      }
      if (best) {
        hits++;
        best.entry.usedAt = now();
        return {
          hit: true,
          value: best.entry.value,
          answerId: best.entry.answerId,
          groupId: best.entry.groupId,
          entryId: best.entry.id,
          score: Number(best.score.toFixed(6)),
          matchedText: best.entry.text,
          key: best.entry.key,
          ctxFp: ctx?.ctxFp ?? 'solo',
          resolvedEntities: ctx?.resolvedEntities ?? [],
        };
      }
      misses++;
      return { hit: false, ctxFp: ctx?.ctxFp ?? 'solo', resolvedEntities: ctx?.resolvedEntities ?? [] };
    },
    invalidateByGroup(groupId) {
      let n = 0;
      for (let i = entries.length - 1; i >= 0; i--) if (entries[i].groupId === groupId) { entries.splice(i, 1); n++; }
      return n;
    },
    get stats() { return { size: entries.length, hits, misses, rate: hits + misses ? hits / (hits + misses) : 0 }; },
  };
}
