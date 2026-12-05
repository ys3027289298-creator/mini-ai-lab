
// 内容安全：分级、拦截策略、人审队列、误伤率
const LEVELS = ['safe', 'review', 'block'];

export function classify(score, { reviewAt = 0.5, blockAt = 0.85 } = {}) {
  if (typeof score !== 'number' || score < 0 || score > 1) return null;
  if (score >= blockAt) return 'block';
  if (score >= reviewAt) return 'review';
  return 'safe';
}

// 不同场景对误伤的容忍不同：面向儿童的宁可错杀
export function thresholdFor(context) {
  const t = {
    children: { reviewAt: 0.2, blockAt: 0.6 },
    public: { reviewAt: 0.5, blockAt: 0.85 },
    internal: { reviewAt: 0.7, blockAt: 0.95 },
  };
  return t[context] ?? t.public;
}

export function createReviewQueue({ maxSize = 100 } = {}) {
  const items = [];
  return {
    push({ id, text, score }) {
      if (items.length >= maxSize) {
        // 满了丢最低分的，避免高质量样本被挤掉
        items.sort((a, b) => a.score - b.score);
        if (items.length && score <= items[0].score) return { ok: false, reason: 'full_low_score' };
        items.shift();
      }
      items.push({ id, text, score, at: Date.now() });
      items.sort((a, b) => b.score - a.score);
      return { ok: true, size: items.length };
    },
    next() { return items.shift() ?? null; },
    peek() { return items[0] ?? null; },
    get size() { return items.length; },
  };
}

// 误伤率：被拦的样本里，人工判为正常的比例
export function falsePositiveRate(blocked, judgedNormal) {
  if (blocked <= 0 || judgedNormal < 0 || judgedNormal > blocked) return -1;
  return judgedNormal / blocked;
}
