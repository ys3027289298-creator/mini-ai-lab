
// 提示词版本：版本链、回滚、灰度、差异
export function createRegistry() {
  const versions = new Map();
  const active = new Map();
  return {
    // 每次发布生成新版本号，历史不覆盖
    publish(name, content, meta = {}) {
      const list = versions.get(name) ?? [];
      const v = { version: list.length + 1, content, meta, at: list.length };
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
      if (!this.get(name, version)) return { ok: false, reason: 'not_found' };
      active.set(name, version);
      return { ok: true, version };
    },
    current(name) {
      const v = active.get(name);
      return v === undefined ? this.get(name) : this.get(name, v);
    },
    // 灰度：按用户分桶决定用新版还是旧版
    pick(name, user, { percent = 100 } = {}) {
      const list = versions.get(name);
      if (!list?.length) return null;
      if (list.length === 1) return list[0];
      let h = 0x811c9dc5;
      const s = String(user);
      for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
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
