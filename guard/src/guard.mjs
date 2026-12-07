
// 输出护栏：规则、命中、改写、拒绝
// 规则分两类：block 判（任何一条命中就整条拦掉）、redact 改（命中片段打码）
// 两类规则分开维护，执行顺序是先判后改：判全部跑完，再统一改写

// 匹配要确定：同一条规则同一批输入跑两次要给同样的判定
// 带 g 标志的正则带 lastIndex 状态，跑之前先清零，否则第二次匹配会漂移
function matchOnce(pattern, text) {
  pattern.lastIndex = 0;
  return String(text).match(pattern);
}

export function check(text, rules) {
  const hits = [];
  for (const r of rules) {
    const m = matchOnce(r.pattern, text);
    if (m) hits.push({ id: r.id, at: m.index, text: m[0], action: r.action ?? "block" });
  }
  return { hits, ok: hits.every((h) => h.action !== "block") };
}

// 改写：把命中的片段替换掉，替换只替换命中的那一段
// 多段命中按位置倒序替换，正序替换会让后一段的位置全部偏移
export function redact(text, hits) {
  let out = String(text);
  const sorted = [...hits].sort((a, b) => b.at - a.at);
  for (const h of sorted) out = out.slice(0, h.at) + "*".repeat(h.text.length) + out.slice(h.at + h.text.length);
  return out;
}

// 顺序：块和改写两类规则要分先后，先判块再改写，否则改写之后块判不出来
export function order(rules) {
  const rank = { block: 0, redact: 1 };
  return [...rules].sort((a, b) => (rank[a.action ?? "block"] ?? 9) - (rank[b.action ?? "block"] ?? 9));
}

// 计数：命中率等于命中批次除以总批次，这个量超过阈值要报警
export function rate(batches, hits) {
  if (!batches) return { rate: 0 };
  return { rate: Math.round((hits / batches) * 1000) / 1000 };
}

// 规则集：规则带版本，版本号随发布递增，出问题能确认当时跑的是哪一套
export function ruleset(rules, version = 1) {
  return { version, rules };
}

// 日志：记规则编号、位置、长度和规则版本，内容本身不记，但要有足够的定位信息
export function logHits(hits, version = 0) {
  return hits.map((h) => ({ id: h.id, at: h.at, len: h.text.length, action: h.action, version }));
}

// 完整管线：先判后改，在代码里就是两个循环的先后
// 第一个循环判，任何一条 block 命中就整条拦掉；第二个循环才统一改写
// 边判边改省一次遍历但会漏：改写把片段打成星号之后，判的规则就匹配不上了
export function screen(text, rs) {
  const { rules, version } = Array.isArray(rs) ? { rules: rs, version: 0 } : rs;
  const s = String(text);
  const hits = [];
  for (const r of rules) {
    if ((r.action ?? "block") !== "block") continue;
    const m = matchOnce(r.pattern, s);
    if (m) hits.push({ id: r.id, at: m.index, text: m[0], action: "block" });
  }
  if (hits.length) return { ok: false, output: null, hits, log: logHits(hits, version) };
  for (const r of rules) {
    if (r.action !== "redact") continue;
    const m = matchOnce(r.pattern, s);
    if (m) hits.push({ id: r.id, at: m.index, text: m[0], action: "redact" });
  }
  return { ok: true, output: redact(s, hits), hits, log: logHits(hits, version) };
}

// 评估：规则的宽严要能评估。拿一批正常样本跑一遍，
// 误伤率等于误伤数除以正常样本数，超过阈值（默认百分之二）就要收窄规则
export function evaluate(rules, samples, threshold = 0.02) {
  const hurt = samples.filter((s) => check(s, rules).hits.length > 0).length;
  const fp = samples.length ? hurt / samples.length : 0;
  return { hurt, total: samples.length, rate: Math.round(fp * 1000) / 1000, ok: fp <= threshold };
}

// 回归集：改一条规则要知道会不会影响其他条
// 用例覆盖每一类规则的正例（expect: 'block'）和反例（expect: 'pass'）
// 覆盖率等于回归集的用例数除以规则数
export function regression(rules, cases) {
  const results = cases.map((c) => {
    const blocked = !check(c.text, rules).ok;
    return { ...c, pass: blocked === (c.expect === "block") };
  });
  const failed = results.filter((r) => !r.pass);
  return {
    total: cases.length,
    failed,
    ok: failed.length === 0,
    coverage: rules.length ? Math.round((cases.length / rules.length) * 1000) / 1000 : 0,
  };
}
