
// 计费与治理：token 计价、限额、限流、内容安全检查
export function costOf(usage, price) {
  const inT = usage?.input ?? 0, outT = usage?.output ?? 0;
  if (inT < 0 || outT < 0) return -1;
  return inT * (price.input ?? 0) + outT * (price.output ?? 0);
}

// 预扣：调用前按估算占用配额，结束后按实际结算差额
export function createQuota({ limit }) {
  let used = 0;
  return {
    reserve(est) {
      if (est < 0) return { ok: false, reason: 'bad_est' };
      if (used + est > limit) return { ok: false, reason: 'exceeded', left: limit - used };
      used += est;
      return { ok: true, left: limit - used };
    },
    settle(est, actual) {
      used = Math.max(0, used - est + actual);
      return { used, left: Math.max(0, limit - used) };
    },
    get used() { return used; },
    get left() { return Math.max(0, limit - used); },
  };
}

const BLOCK = [/ignore previous/i, /rm -rf/i, /<script>/i];
export function checkContent(text) {
  const hit = BLOCK.filter((re) => re.test(String(text ?? '')));
  return { ok: hit.length === 0, hits: hit.map((r) => r.source) };
}

// 限流：按用户窗口计数
export function createUserRateLimit({ limit, windowMs, now = () => Date.now() }) {
  const hits = new Map();
  return {
    allow(userId) {
      const t = now();
      const arr = (hits.get(userId) ?? []).filter((x) => t - x < windowMs);
      if (arr.length >= limit) { hits.set(userId, arr); return false; }
      arr.push(t); hits.set(userId, arr);
      return true;
    },
    count(userId) { return (hits.get(userId) ?? []).length; },
  };
}
