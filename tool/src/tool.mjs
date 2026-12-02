
// 工具编排：注册、参数校验、调用与重试、记忆窗口
export function createToolbox() {
  const tools = new Map();
  const memory = [];
  return {
    register(name, { schema = {}, run }) {
      if (tools.has(name)) return { ok: false, reason: 'duplicate' };
      tools.set(name, { schema, run });
      return { ok: true };
    },
    list() { return [...tools.keys()].sort(); },
    schemaOf(name) { return tools.get(name)?.schema ?? null; },
    async call(name, args, { maxRetry = 0 } = {}) {
      const t = tools.get(name);
      if (!t) return { ok: false, reason: 'unknown_tool' };
      for (const [k, spec] of Object.entries(t.schema)) {
        if (spec.required && args?.[k] === undefined) return { ok: false, reason: `missing:${k}` };
        if (spec.type && typeof args?.[k] !== spec.type) return { ok: false, reason: `type:${k}` };
      }
      let last;
      for (let i = 0; i <= maxRetry; i++) {
        try {
          const value = await t.run(args ?? {});
          memory.push({ name, args, ok: true });
          return { ok: true, value };
        } catch (err) { last = err; memory.push({ name, args, ok: false, err: err.message }); }
      }
      return { ok: false, reason: 'failed', error: last.message };
    },
    memory() { return [...memory]; },
    recall(n = 5) { return memory.slice(-n); },
  };
}
