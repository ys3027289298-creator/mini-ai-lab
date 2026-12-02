
// 提示词版本：版本链、回滚、灰度、差异、发布审计、版本粒度
export function createRegistry() {
  const versions = new Map();
  const active = new Map();
  const releases = new Map();
  let seq = 0;
  return {
    // 每次发布生成新版本号，历史不覆盖
    publish(name, content, meta = {}) {
      const list = versions.get(name) ?? [];
      const v = { name, version: list.length + 1, content, meta, at: list.length, hash: fnv1a(content) };
      list.push(v);
      versions.set(name, list);
      return v;
    },
    get(name, version) {
      const list = versions.get(name);
      if (!list) return null;
      return version === undefined ? list[list.length - 1] : list.find((x) => x.version === version) ?? null;
    },
    // 回滚把激活版本指回旧的，不删历史
    activate(name, version) {
      const v = this.get(name, version);
      if (!v) return { ok: false, reason: 'not_found' };
      active.set(name, version);
      return { ok: true, version };
    },
    current(name) {
      const v = active.get(name);
      return v === undefined ? this.get(name) : this.get(name, v);
    },
    // 发布即留痕：线上行为由生效版本决定，版本号必须可追溯
    release(name, { version, env = 'prod', at = ++seq, actor = 'system' } = {}) {
      const v = this.get(name, version);
      if (!v) return { ok: false, reason: 'not_found' };
      active.set(name, v.version);
      const log = releases.get(name) ?? [];
      const rec = { releaseId: log.length + 1, name, env, version: v.version, hash: v.hash, at, actor };
      log.push(rec);
      releases.set(name, log);
      return { ok: true, ...rec };
    },
    // 按环境/时间查生效记录，出问题能定位到具体版本
    history(name) { return releases.get(name) ?? []; },
    // 灰度：按用户分桶决定用新版还是旧版
    pick(name, user, { percent = 100 } = {}) {
      const list = versions.get(name);
      if (!list?.length) return null;
      if (list.length === 1) return list[0];
      const h = fnv1a(String(user));
      const isNew = (h % 100) < percent;
      return isNew ? list[list.length - 1] : list[list.length - 2];
    },
    // 差异：按行比，返回增删
    diff(a, b) {
      const la = String(a).split('\n'), lb = String(b).split('\n');
      const added = lb.filter((l) => !la.includes(l));
      const removed = la.filter((l) => !lb.includes(l));
      return { added, removed };
    },
    count(name) { return versions.get(name)?.length ?? 0; },
  };
}

// 32 位 FNV-1a，版本指纹与缓存键都用它
export function fnv1a(s) {
  let h = 0x811c9dc5;
  const str = String(s);
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}

// 两种管理方式对照：跟着代码走可追溯但要发版；配置中心灵活但历史要自己建
export const BACKENDS = {
  code: {
    key: 'code',
    mutable: false,
    hotReload: false,
    builtinHistory: true,
    changeCost: 'release', // 改动必须走发版流程
  },
  configCenter: {
    key: 'configCenter',
    mutable: true,
    hotReload: true,
    builtinHistory: false, // 历史需要自己建（release 日志）
    changeCost: 'log',
  },
};

// 配置中心模式：指针可热切换，所有切换必须写发布日志，否则历史无法追溯
export function createConfigRegistry({ now = () => Date.now() } = {}) {
  const r = createRegistry();
  return {
    backend: BACKENDS.configCenter,
    publish: r.publish.bind(r),
    get: r.get.bind(r),
    count: r.count.bind(r),
    diff: r.diff.bind(r),
    // 热切换：不发版也能改生效版本，但每次切换留痕
    activate(name, version, { actor = 'ops' } = {}) {
      const res = r.activate(name, version);
      if (!res.ok) return res;
      const rec = r.release(name, { version, env: 'config', at: now(), actor });
      return { ok: true, version, releaseId: rec.releaseId };
    },
    current: r.current.bind(r),
    history: r.history.bind(r),
  };
}

// ---- 版本粒度：整份提示词一个版本，还是按小节（## 标题）分别出版本 ----
export function splitSections(content) {
  const lines = String(content).split('\n');
  const secs = [];
  let cur = { title: '(root)', lines: [] };
  for (const l of lines) {
    if (l.startsWith('## ')) {
      if (cur.lines.length || cur.title !== '(root)') secs.push(cur);
      cur = { title: l.slice(3).trim(), lines: [] };
    } else {
      cur.lines.push(l);
    }
  }
  secs.push(cur);
  return secs;
}

// 一次改动触及的版本单位数：粒度越细，单位越小但版本条目越多
export function changeUnits(before, after, { granularity = 'prompt' } = {}) {
  if (String(before) === String(after)) return 0;
  if (granularity === 'prompt') return 1;
  const a = splitSections(before), b = splitSections(after);
  const map = new Map(a.map((s) => [s.title, s.lines.join('\n')]));
  let n = 0;
  for (const s of b) if (map.get(s.title) !== s.lines.join('\n')) n++;
  return n;
}

// 粒度建议：多小节且改动只触及其中一部分时按小节管；全量改动或单小节时整份管
export function recommendGranularity(before, after) {
  const total = splitSections(after).length;
  if (total <= 1) return 'prompt';
  const units = changeUnits(before, after, { granularity: 'section' });
  return units < total ? 'section' : 'prompt';
}

// 细则可控但成本高：版本条目数 = 小节数 × 发布轮次，条目越多审计/存储成本越高
export function versioningCost(sections, rounds, { granularity = 'prompt' } = {}) {
  const units = granularity === 'section' ? Math.max(1, sections) : 1;
  return units * rounds;
}

// ---- 可重放：同一份提示词重放两次，要给出同样的输出分布 ----

// 确定性随机源：种子相同则抽样序列完全一致，种子默认取提示词内容指纹
export function createRng(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 按提示词版本的内容指纹派生种子，保证同版本重放一致、换版本必然不同
export function replaySeed(version) {
  return fnv1a(`${version.name ?? ''}:${version.version ?? 0}:${version.content ?? ''}`);
}

// 一次带种子的抽样：在候选项上按权重抽取，温度只影响权重不影响确定性
export function sampleOnce(promptVersion, choices, { temperature = 1, rng } = {}) {
  const next = rng ?? createRng(replaySeed(promptVersion));
  const weights = choices.map((c) => Math.pow(c.weight ?? 1, 1 / Math.max(0.01, temperature)));
  const total = weights.reduce((a, b) => a + b, 0);
  let r = next() * total;
  for (let i = 0; i < choices.length; i++) {
    r -= weights[i];
    if (r <= 0) return { choice: choices[i].value, index: i };
  }
  return { choice: choices[choices.length - 1].value, index: choices.length - 1 };
}

// 重放 n 次取经验分布
export function replayDistribution(promptVersion, choices, { n = 100, temperature = 1 } = {}) {
  const next = createRng(replaySeed(promptVersion));
  const counts = new Map(choices.map((c) => [c.value, 0]));
  for (let i = 0; i < n; i++) {
    const { choice } = sampleOnce(promptVersion, choices, { temperature, rng: next });
    counts.set(choice, (counts.get(choice) ?? 0) + 1);
  }
  const dist = {};
  for (const [k, c] of counts) dist[k] = c / n;
  return dist;
}

// 总变差距离（TVD）：两个分布之间最大相差多少，0 表示完全一致
export function tvd(a, b) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  let s = 0;
  for (const k of keys) s += Math.abs((a[k] ?? 0) - (b[k] ?? 0));
  return s / 2;
}

// 重放一致性：两次重放的分布差不超过容差（默认 0.2，对应结论误差不超过两成）
export function replayConsistent(promptVersion, choices, { n = 200, tolerance = 0.2, temperature = 1 } = {}) {
  const d1 = replayDistribution(promptVersion, choices, { n, temperature });
  const d2 = replayDistribution(promptVersion, choices, { n, temperature });
  const gap = tvd(d1, d2);
  return { ok: gap <= tolerance, gap, tolerance, d1, d2 };
}
