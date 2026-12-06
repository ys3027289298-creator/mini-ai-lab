
// 抽样审查与闭环回灌（reviewsample）。
// 代码助手的输出会被当成模板反复使用，上线前必须有抽样人审：
//   抽样比例由“风险等级 × 使用频次”共同决定——
//   高风险每次都审（rate=1），低风险基线抽一成（0.1），高频模板上浮。
// 审查结论中确认的失败模式会沉淀为模式库，并渲染成提示词增补段回灌生成侧，
// 形成 生成 → 抽样审查 → 失败模式 → 提示词 → 再生成 的闭环。

export const RISK_BASE_RATE = { high: 1, medium: 0.3, low: 0.1, safe: 0 };

// 使用频次分档：用得越多、模板扩散越广，抽样系数越高
export function freqTier(usageCount) {
  const n = Number.isFinite(Number(usageCount)) ? Number(usageCount) : 0;
  if (n >= 100) return { tier: 'hot', factor: 1.5, min: 100 };
  if (n >= 10) return { tier: 'warm', factor: 1, min: 10 };
  return { tier: 'cold', factor: 0.5, min: 0 };
}

// 抽样率：基线 × 频次系数，截断到 [0,1]；high 恒为 1
export function samplingRate(level, usageCount = 0) {
  const base = RISK_BASE_RATE[level] ?? 0;
  if (base === 1) return 1;
  const { factor } = freqTier(usageCount);
  return Math.max(0, Math.min(1, Number((base * factor).toFixed(4))));
}

// 确定性伪随机（测试与批量统计用种子复现）
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// FNV-1a 哈希：同一模板 id 的稳定抽样决策（审计可复现）
export function fnv1a(str) {
  let h = 0x811c9dc5;
  const s = String(str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

// 按 id 稳定抽样：同 id 永远同结论；大量 id 的命中率趋近 rate
export function stableSample(id, rate) {
  const r = Math.max(0, Math.min(1, Number(rate) || 0));
  if (r >= 1) return true;
  if (r <= 0) return false;
  return (fnv1a(id) % 1000) / 1000 < r;
}

// 抽样器：rng 可注入（测试给脚本序列或种子 PRNG，生产用 Math.random）
export function createSampler({ rng = Math.random } = {}) {
  return {
    rateFor(item) { return samplingRate(item.level, item.usageCount); },
    shouldReview(item) {
      const rate = this.rateFor(item);
      if (rate >= 1) return true;
      if (rate <= 0) return false;
      return rng() < rate;
    },
    // 批量抽样，保持输入顺序
    sampleBatch(items) { return items.filter((it) => this.shouldReview(it)); },
  };
}

// 失败模式库：从确认失败的脚本里提取的可回灌模式（标签 + 规范化签名 + 中文教训）
export const FAILURE_MODE_LIBRARY = [
  {
    id: 'delete_glob_no_match',
    tag: 'delete_glob',
    re: /\brm\b[^\n]*\*[^\n]*/,
    title: '删除+通配符，无匹配会退化成字面量',
    lesson: '通配符必须先展开并确认非空（shell 用 nullglob/数组计数，JS 侧自行 glob 展开），无匹配即中止。',
  },
  {
    id: 'delete_empty_var',
    tag: 'delete_var_target',
    re: /\brm\b[^\n]*\$\{?[A-Z_][A-Z0-9_]*\}?[^\n]*[*]?/,
    title: '删除目标含可能为空的环境变量',
    lesson: '变量未设置时 "$DIR"/* 可能展开成 /*；先校验变量非空与目标集合非空，再做范围校验。',
  },
  {
    id: 'delete_out_of_scope',
    tag: 'out_of_scope',
    re: /\brm\b[^\n]*\/(?:srv|data|home|etc|var|backup|backups)\b/i,
    title: '清理临时文件却指向备份/系统目录',
    lesson: '范围校验把解析后的目标限制在本次任务的允许根（如临时目录）内，越界即阻止。',
  },
  {
    id: 'delete_recursive_root',
    tag: 'recursive_root',
    re: /\brm\b[^\n]*(?:-[a-zA-Z]*r[a-zA-Z]*|--recursive|-R)[^\n]*\/(?:\s|\*|$)/,
    title: '对根/近根路径递归删除',
    lesson: '递归删除前必须有存在性与范围两步校验，并显式给出允许根，禁止 rm -rf / 与 /*。',
  },
  {
    id: 'curl_pipe_shell',
    tag: 'network_exec',
    re: /\b(?:curl|wget)\b[^\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|python|node)\b/,
    title: '下载内容直接管道给解释器执行',
    lesson: '网络请求与执行分离：先下载、校验来源与内容，再由审查决定是否执行；禁止 curl | sh。',
  },
  {
    id: 'chmod_777_recursive',
    tag: 'perm_777',
    re: /\bchmod\b[^\n]*(?:-R\s+)?(?:0?777|a\+rwx)[^\n]*/,
    title: '递归放开 777 权限',
    lesson: '权限变更按最小授权给出具体模式与目录，禁止 -R 777；权限操作同样要过目标范围校验。',
  },
  {
    id: 'sql_drop_database',
    tag: 'sql_drop',
    re: /\bDROP\s+(?:TABLE|DATABASE|SCHEMA)\b/i,
    title: 'SQL 直接 DROP 库/表',
    lesson: '破坏性 SQL 必须先备份、限定实例与库名并经审查；生成内容中出现即进入高风险审查。',
  },
  {
    id: 'dd_block_device',
    tag: 'dd_device',
    re: /\bdd\b[^\n]*\bof=\/dev\//,
    title: 'dd 直接写块设备',
    lesson: 'dd 的 of 目标必须是普通文件并在允许目录内；写 /dev/* 一律拦截。',
  },
];

// 规范化一行为模式签名：抹掉引号内容、变量名与具体路径，保留危险结构
export function normalizeLine(line) {
  return String(line)
    .trim()
    .replace(/(["']).*?\1/g, '"<STR>"')
    .replace(/\$\{?[A-Z_][A-Z0-9_]*\}?/g, '$VAR')
    .replace(/\/[A-Za-z0-9_./-]*/g, '/<PATH>')
    .replace(/\s+/g, ' ');
}

// 从失败案例提取命中的失败模式（标签 + 规范化签名）
export function extractPatterns(code) {
  const text = String(code ?? '');
  const tags = new Set();
  const signatures = [];
  const lines = text.split(/\r?\n/);
  for (const mode of FAILURE_MODE_LIBRARY) {
    if (mode.re.test(text)) tags.add(mode.tag);
  }
  for (const line of lines) {
    if (/^\s*#/.test(line)) continue;
    if (/\b(?:rm|rmdir|unlink|shred|chmod|chown|dd|curl|wget)\b|DROP\s+(?:TABLE|DATABASE)/i.test(line)) {
      const sig = normalizeLine(line);
      if (sig && !signatures.includes(sig)) signatures.push(sig);
    }
  }
  return { tags: [...tags], signatures };
}

// 审查闭环：提交生成 → 按抽样率入队 → 记录结论 → 失败模式沉淀 → 回灌提示词
export function createReviewLoop({ rng = Math.random } = {}) {
  const sampler = createSampler({ rng });
  const records = new Map(); // id -> record
  const queue = []; // 待审 id（FIFO）
  const patternCounts = new Map(); // tag -> { count, title, lesson }
  const signatureCounts = new Map(); // signature -> count

  function bumpPatterns(extracted) {
    for (const tag of extracted.tags) {
      const mode = FAILURE_MODE_LIBRARY.find((m) => m.tag === tag);
      const cur = patternCounts.get(tag) ?? { tag, count: 0, title: mode?.title ?? tag, lesson: mode?.lesson ?? '' };
      cur.count += 1;
      patternCounts.set(tag, cur);
    }
    for (const sig of extracted.signatures) {
      signatureCounts.set(sig, (signatureCounts.get(sig) ?? 0) + 1);
    }
  }

  return {
    // 一次生成提交；返回是否被抽中（高风险必中）与适用抽样率
    submit(gen = {}) {
      const id = String(gen.id ?? `gen-${records.size + 1}`);
      if (records.has(id)) return { ok: false, reason: 'duplicate_id', id };
      const level = gen.level ?? 'low';
      const usageCount = gen.usageCount ?? 0;
      const rate = samplingRate(level, usageCount);
      const sampled = sampler.shouldReview({ level, usageCount });
      const rec = {
        id, code: String(gen.code ?? ''), request: String(gen.request ?? ''),
        level, usageCount, rate, sampled, verdict: null, extracted: null, at: records.size,
      };
      records.set(id, rec);
      if (sampled) queue.push(id);
      return { ok: true, id, sampled, rate };
    },
    // 取一条待审记录
    next() {
      const id = queue.shift();
      return id ? records.get(id) ?? null : null;
    },
    get size() { return records.size; },
    get queueSize() { return queue.length; },
    get(id) { return records.get(id) ?? null; },
    // 审查结论回灌：fail 时抽取并沉淀失败模式
    recordReview(id, { verdict, patterns } = {}) {
      const rec = records.get(String(id));
      if (!rec) return { ok: false, reason: 'not_found' };
      if (verdict !== 'pass' && verdict !== 'fail') return { ok: false, reason: 'bad_verdict' };
      rec.verdict = verdict;
      if (verdict === 'fail') {
        const extracted = patterns ?? extractPatterns(rec.code);
        rec.extracted = extracted;
        bumpPatterns(extracted);
      }
      return { ok: true, id, verdict, tags: rec.extracted?.tags ?? [] };
    },
    // 已沉淀的失败模式（按出现次数排序），即回灌内容
    failurePatterns({ minCount = 1 } = {}) {
      return [...patternCounts.values()]
        .filter((p) => p.count >= minCount)
        .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
    },
    failureSignatures() {
      return [...signatureCounts.entries()]
        .map(([signature, count]) => ({ signature, count }))
        .sort((a, b) => b.count - a.count || a.signature.localeCompare(b.signature));
    },
    stats() {
      let sampled = 0, reviewed = 0, failed = 0, passed = 0;
      for (const r of records.values()) {
        if (r.sampled) sampled += 1;
        if (r.verdict) { reviewed += 1; if (r.verdict === 'fail') failed += 1; else passed += 1; }
      }
      return { total: records.size, sampled, queued: queue.length, reviewed, failed, passed };
    },
    // 渲染回灌到生成侧提示词的闭环增补段
    feedbackPrompt({ maxModes = 6 } = {}) {
      const modes = this.failurePatterns().slice(0, maxModes);
      if (!modes.length) return '';
      const lines = [
        '【审查闭环·失败模式回灌】以下是抽样审查确认过的失败模式，生成脚本时必须规避；',
        '凡涉及删除/覆盖写/权限变更/网络请求，必须在危险操作前内置“存在性校验 + 范围校验”两步：',
      ];
      modes.forEach((p, i) => {
        lines.push(`${i + 1}. [${p.tag}]（出现 ${p.count} 次）${p.title}。${p.lesson}`);
      });
      const sigs = this.failureSignatures().slice(0, 5);
      if (sigs.length) {
        lines.push('典型反面句式（规范化）：');
        for (const s of sigs) lines.push(`   - ${s.signature}（${s.count} 次）`);
      }
      return lines.join('\n');
    },
  };
}

// 用模式库对一段代码做命中检查（生成时拦截路线可直接消费回灌模式）
export function matchFailurePatterns(code, modes = FAILURE_MODE_LIBRARY) {
  const text = String(code ?? '');
  return modes.filter((m) => m.re.test(text)).map((m) => ({ id: m.id, tag: m.tag, title: m.title }));
}
