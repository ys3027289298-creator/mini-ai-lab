
// 上下文长度管理：分语言计数、按结构切分、相关度选段、滚动压缩、方案排序
// 规则链对应一次线上事故：长合同被字符数/2 低估 -> 超限 -> 按长度截断丢了后半关键条款 ->
// 多轮追问后历史累积又超限。三个可调数：计数系数、切分粒度、历史保留轮次。

// ---------- 1. 计数：汉字一个算一个单位，英文等约四五个字符一个 ----------
// 计数 = 汉字数 * 1 + 其他字符数 * 0.25（空白不计）。
// 旧法按字符数/2 估，中文文档会低估到实际的一半，于是以为没超、实际超了。
const CJK = /[㐀-䶿一-鿿豈-﫿]/;

export function countUnits(text) {
  const s = String(text ?? '');
  let cjk = 0;
  let other = 0;
  for (const ch of s) {
    if (CJK.test(ch)) cjk += 1;
    else if (/\s/.test(ch)) continue;
    else other += 1;
  }
  return { cjk, other, total: cjk + other * 0.25 };
}

// 旧估算（字符数 / 2）与新估算的相对误差，暴露用错系数的偏差
export function countError(text) {
  const s = String(text ?? '');
  const naive = s.length / 2;
  const accurate = countUnits(s).total;
  if (!(accurate > 0)) return 0;
  return Math.abs(naive - accurate) / accurate;
}

// ---------- 2. 按结构切分，而不是按长度切 ----------
// 合同认章节条款，代码认函数；没有结构标记才退回段落/句子。按长度硬切会把首尾结论切掉。
const HEADING = /^\s*(?:第[0-9零一二三四五六七八九十百千]+[章节条]|[0-9]+(?:\.[0-9]+)*[\s、.．]|[#]{1,6}\s+)/;
const FUNC = /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)|^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(/;

export function splitStructure(text, { maxLen = 400 } = {}) {
  const s = String(text ?? '');
  if (!s.trim()) return [];
  const lines = s.split('\n');
  const sections = [];
  let cur = null;
  const flush = () => {
    if (cur && cur.text.trim()) sections.push(cur);
  };
  for (const line of lines) {
    const h = HEADING.exec(line);
    const f = FUNC.exec(line);
    const isHead = h || f;
    if (isHead) {
      flush();
      const title = line.trim();
      cur = { title, kind: f ? 'function' : 'heading', text: line + '\n' };
    } else if (cur) {
      // 段内仍要兜底：单节超粒度就按句子边界再切，不让一节无限长
      if (cur.text.length + line.length > maxLen && /[。！？.!?]\s*$/.test(cur.text)) {
        flush();
        cur = { title: cur.title, kind: cur.kind, text: line + '\n' };
      } else {
        cur.text += line + '\n';
      }
    } else {
      cur = { title: '', kind: 'body', text: line + '\n' };
    }
  }
  flush();
  // 无任何结构标记：退按段落（空行）切，再不行按句切
  if (sections.length <= 1) {
    const paras = s.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    if (paras.length > 1) return paras.map((p, i) => ({ title: '', kind: 'paragraph', text: p, index: i }));
  }
  return sections.map((x, i) => ({ ...x, text: x.text.trim(), index: i }));
}

// ---------- 3. 相关度：挑哪些段由该段与用户问题的相关度定出 ----------
// 字符集合交并比，无查询时给中性分，保证可复现、不依赖外部模型
export function relevance(section, query) {
  const q = String(query ?? '').trim();
  if (!q) return 0.5;
  const a = new Set(String(section));
  const b = new Set(q);
  let inter = 0;
  for (const c of b) if (a.has(c)) inter++;
  let hits = 0;
  for (const token of q.split(/\s+/).filter(Boolean)) {
    if (section.includes(token)) hits += 1;
  }
  const cover = inter / Math.max(1, b.size);
  return Math.min(1, cover * 0.7 + Math.min(1, hits / 2) * 0.3);
}

// 在预算内按相关度贪心选段；mustKeep 的段（如首尾）无条件保留
export function selectSections(sections, query, { budget = Infinity, mustKeep = [] } = {}) {
  const ranked = sections.map((sec, i) => ({
    sec,
    i,
    score: relevance(sec.text, query),
    cost: countUnits(sec.text).total,
  }));
  const keep = new Set(mustKeep.filter((i) => i >= 0 && i < sections.length));
  const picked = [];
  let used = 0;
  for (const i of keep) {
    picked.push(ranked[i].sec);
    used += ranked[i].cost;
  }
  // 分数相同按原序号，保证同一份文档重放两次切分一致
  const rest = ranked.filter((r) => !keep.has(r.i)).sort((a, b) => (b.score - a.score) || (a.i - b.i));
  for (const r of rest) {
    if (used + r.cost > budget) continue;
    picked.push(r.sec);
    used += r.cost;
  }
  return { sections: picked.sort((a, b) => a.index - b.index), used, dropped: sections.length - picked.length };
}

// ---------- 4. 按任务类型定截断松紧 ----------
// 总结类要保留全貌（首尾必保，再按相关度补）；问答类只要相关段
export function applyPolicy(sections, query, { task = 'qa', budget = Infinity } = {}) {
  if (task === 'summarize') {
    const last = sections.length - 1;
    const mustKeep = sections.length ? [0, last].filter((v, i, arr) => arr.indexOf(v) === i) : [];
    const r = selectSections(sections, query, { budget, mustKeep });
    return { ...r, policy: 'summarize', reason: '保留全貌：首节交代主题、末节常是结论，无条件保留' };
  }
  const r = selectSections(sections, query, { budget, mustKeep: [] });
  return { ...r, policy: 'qa', reason: '只保留与问题相关的段，无关段直接丢' };
}

// ---------- 5. 多轮历史滚动压缩，压缩比要算净收益 ----------
// 压缩后总量 = 摘要长度 + 保留轮次的原文长度；只有小于原总量才值得压。
// 保留轮次是第三个可调数：压得狠省长度但丢信息，压得松反之。
export function rollHistory(messages, { keepRecent = 3, summaryUnits = 20 } = {}) {
  const list = messages.map((m, i) => ({
    index: i,
    text: String(m?.text ?? m ?? ''),
    units: countUnits(m?.text ?? m ?? '').total,
  }));
  const original = list.reduce((a, m) => a + m.units, 0);
  if (list.length <= keepRecent) {
    return { compressed: false, recent: list, older: [], summary: null, before: original, after: original, saved: 0 };
  }
  const older = list.slice(0, list.length - keepRecent);
  const recent = list.slice(-keepRecent);
  const recentUnits = recent.reduce((a, m) => a + m.units, 0);
  const after = summaryUnits + recentUnits;
  const saved = original - after;
  return {
    compressed: saved > 0,
    recent,
    older,
    summary: older.map((m) => m.text.slice(0, 20)).join(' / '),
    summaryUnits,
    before: original,
    after,
    saved, // 净收益；<=0 表示这次压缩不划算，调用方应放弃压缩
  };
}

// ---------- 6. 一次性塞满 vs 分段处理再汇总：按信息损失与调用次数排序 ----------
// 分段时每段都要重复一遍系统提示，重复量 = 段数 * 提示长度；
// 段数超过阈值（重复开销超过正文）时改用「一次给全部段、让模型自己定位」。
export function planStrategy({ docUnits, limit, sysUnits, segUnits, lossPerSegment = 0.1 }) {
  const sections = Math.max(1, Math.ceil(docUnits / segUnits));
  const options = [];

  if (docUnits <= limit) {
    options.push({ kind: 'oneshot', calls: 1, loss: 0, totalUnits: docUnits + sysUnits, fits: true });
  }

  const repeatOverhead = sections * sysUnits;
  options.push({
    kind: 'segmented',
    calls: sections,
    loss: Math.min(1, (sections - 1) * lossPerSegment), // 跨段关系丢失随段数累积
    totalUnits: docUnits + repeatOverhead,
    repeatOverhead,
    fits: true,
  });

  // 阈值：系统提示重复量超过正文本身，逐段处理的开销已经不值。
  // 仅在文档本身超限（oneshot 不可行）时才启用自定位——放得下时 oneshot 永远最优。
  const switchToSelfLocate = repeatOverhead > docUnits && docUnits > limit;
  if (switchToSelfLocate) {
    options.push({
      kind: 'self_locate',
      calls: 1,
      loss: 0.05, // 模型自行定位有轻微漏看风险，但不重复提示、不切断跨段关系
      totalUnits: docUnits + sysUnits,
      // 该方案本就是为物理超限文档准备的：不要求整体塞得下，故始终视为可行
      fits: true,
    });
  }

  // 排序键：先看是否放得下，再按信息损失、再按调用次数
  const rank = (o) => [(o.fits ? 0 : 1), o.loss, o.calls, o.totalUnits];
  options.sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i];
    return 0;
  });
  return { sections, repeatOverhead, switchToSelfLocate, options, choice: options[0] };
}
