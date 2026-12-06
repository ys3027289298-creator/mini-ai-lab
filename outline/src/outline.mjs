
// 大纲（目录）：
//   1. 宽容解析文档里的标题：规范 ATX、引用块内标题、粗体列表项标题都能识别；
//      代码围栏内的 # 注释不是标题；任何不进目录的候选都进跳过台账并写明原因。
//   2. 建树时补齐跳级（H2 直接到 H4 就补一个占位 H3），真实标题绝不丢弃。
//   3. 编号以正文里作者手写的编号为准，目录只负责跳转；正文没写编号才按层级生成。
//   4. 侧边栏展开状态随新目录重新初始化：保留仍合法的旧 key，丢弃失效 key，补默认展开。
// 设计约束：纯函数、确定性（同一文本解析两次结果深相等）、无外部依赖。

// ---------------------------------------------------------------------------
// 基础建树（既有 API；marks 为 { level, title, ... } 数组）
// fillJumps 默认开启：层级跳级时补齐中间占位层级，真实标题不丢弃。
// 无跳级的输入与旧实现输出一致（占位节点只在跳级时出现）。
// ---------------------------------------------------------------------------
export function build(marks, { fillJumps = true } = {}) {
  const root = [];
  const stack = [{ level: 0, children: root }];
  let phSeq = 0;
  for (const m of marks) {
    const level = m.level;
    // 同级或更浅：弹栈回到合适的父层级
    while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();
    // 层级跳级要补齐：为每个缺失层级插占位节点，真实标题挂到占位链下
    if (fillJumps && level > stack[stack.length - 1].level + 1) {
      let cursor = stack[stack.length - 1];
      for (let lv = cursor.level + 1; lv < level; lv += 1) {
        phSeq += 1;
        const ph = { level: lv, title: "", placeholder: true, synthetic: true, id: `build-ph-${phSeq}`, children: [] };
        cursor.children.push(ph);
        cursor = { level: lv, children: ph.children };
        stack.push(cursor);
      }
    }
    const node = { ...m, children: [] };
    stack[stack.length - 1].children.push(node);
    stack.push({ level, children: node.children });
  }
  return root;
}

// 编号：正文自带编号（bodyNo）时以正文为准；否则按层级用点分隔生成，跳过的层级不占号
export function numbering(nodes, prefix = "") {
  return nodes.map((n, i) => {
    const no = n.bodyNo != null && n.bodyNo !== ""
      ? String(n.bodyNo)
      : (prefix ? `${prefix}.${i + 1}` : String(i + 1));
    return { ...n, no, children: n.children ? numbering(n.children, no) : [] };
  });
}

// 深度限制：太深的大纲要截断，界面上放不下
export function limitDepth(nodes, max, depth = 1) {
  if (depth >= max) return nodes.map((n) => ({ ...n, children: [] }));
  return nodes.map((n) => ({ ...n, children: limitDepth(n.children ?? [], max, depth + 1) }));
}

// 扁平化：导出成带缩进的列表
export function flatten(nodes, depth = 0) {
  const out = [];
  for (const n of nodes) {
    out.push({ title: n.title, no: n.no, depth });
    if (n.children) out.push(...flatten(n.children, depth + 1));
  }
  return out;
}

// ---------------------------------------------------------------------------
// 正文编号提取：作者手写在标题里的编号是编号的唯一事实来源
// ---------------------------------------------------------------------------
const CN_NUM = "0-9一二三四五六七八九十百千两";

// 从标题文本头部拆出作者编号。返回 { title, bodyNo, bodyNoRaw }。
// 支持：3.1.2 / 3.1 / 1. / 1、/ 1) / （一）/ 一、/ 第三章 / 第3节 / 第2部分
export function splitBodyNumber(rawTitle) {
  const s = String(rawTitle ?? "").replace(/\s+/g, " ").trim();

  // 第三章 / 第 3 节 / 第二部分 / 第12章
  let m = s.match(new RegExp(`^第\\s*([${CN_NUM}]+)\\s*([章節节篇部分]+)(?:\\s*[、.．:：\\-]\\s*|\\s+|$)(.*)$`));
  if (m && m[3].trim()) {
    return { title: m[3].trim(), bodyNo: `第${m[1]}${m[2]}`, bodyNoRaw: s.slice(0, s.length - m[3].length).trim() };
  }

  // 点分阿拉伯编号：3.1、3.1.2、12．3（至少含一个“数字.数字”）
  m = s.match(/^(\d{1,2}(?:[.．]\d{1,2})+)\s*[.．、]?\s+(.+)$/);
  if (m) return { title: m[2].trim(), bodyNo: m[1].replace(/．/g, "."), bodyNoRaw: m[0].slice(0, m[0].indexOf(m[2])).trim() };

  // 带括号的中文/阿拉伯序号：（一）标题 / (1) 标题
  m = s.match(new RegExp(`^[（(]\\s*([${CN_NUM}]{1,3})\\s*[）)]\\s*[、.．]?\\s*(.+)$`));
  if (m) return { title: m[2].trim(), bodyNo: m[1], bodyNoRaw: `(${m[1]})` };

  // 单级序号：1. 标题 / 1、标题 / 1) 标题 / 一、标题
  m = s.match(new RegExp(`^([${CN_NUM}]{1,3})\\s*[.．、)]\\s*(.+)$`));
  if (m && (/^\d{1,2}$/.test(m[1]) || /^[一二三四五六七八九十百千两]{1,3}$/.test(m[1]))) {
    return { title: m[2].trim(), bodyNo: m[1], bodyNoRaw: m[0].slice(0, m[0].indexOf(m[2])).trim() };
  }

  return { title: s, bodyNo: null, bodyNoRaw: null };
}

// ---------------------------------------------------------------------------
// 标题候选扫描：宽容但有边界
//   tolerance:
//     'strict'   只认行首规范 ATX（旧生成器/强制规范路线的扫描口径）
//     'balanced' 规范 ATX + 引用块内 ATX + 粗体整行列表项标题（带冒号等强信号）
//     'lenient'  在 balanced 基础上接受无冒号的短粗体列表标题（低置信，留痕）
// 代码围栏（``` / ~~~）内的行一律不是标题。
// ---------------------------------------------------------------------------
const ATX_LINE_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*[ \t]*$/;
const QUOTE_HEAD_RE = /^ {0,3}((?:>[ \t]?)+)/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const LIST_ITEM_RE = /^(\s*)([-*+]|\d{1,2}[.、)])[ \t]+(.+?)\s*$/;
const BOLD_WHOLE_RE = /^(?:\*\*|__)(.+?)(?:\*\*|__)[ \t]*$/;
const COLON_RE = /[:：]/;

function makeCandidate(rec) {
  return {
    id: `h${rec.line}`,
    line: rec.line,
    level: rec.level,
    levelInferred: Boolean(rec.levelInferred),
    title: rec.title,
    rawTitle: rec.rawTitle,
    bodyNo: rec.bodyNo ?? null,
    bodyNoRaw: rec.bodyNoRaw ?? null,
    source: rec.source,                 // atx | blockquote-atx | list-bold
    confidence: rec.confidence,         // high | normal | inferred
    quoteDepth: rec.quoteDepth ?? 0,
    included: true,
    skipReason: null,
    normalized: rec.normalized ?? [],
  };
}

// 扫描全文，返回候选标题（按行序）与诊断日志。
// 候选自带 included 标记；策略过滤（strict 排除非规范形态）在 parseDocument 里做，
// 这样同一份文本可以用两种策略各算一次，台账口径一致。
export function extractHeadings(text, options = {}) {
  const opts = {
    tolerance: "balanced",
    recognizeBlockquote: true,
    recognizeListTitles: true,
    ...options,
  };
  const src = String(text ?? "").replace(/\r\n?/g, "\n");
  const lines = src.split("\n");
  const candidates = [];
  const diagnostics = [];

  let fenceMarker = null; // 当前代码围栏的标记（``` 或 ~~~）
  let nearestAtxLevel = 0; // 最近一个规范 ATX 标题的层级，用于推断列表标题层级

  lines.forEach((line, idx) => {
    const lineNo = idx + 1;

    // 围栏状态切换：围栏内不识别任何标题（API 文档里的 # 注释最容易误伤）
    const fence = line.match(FENCE_RE);
    if (fence) {
      const marker = fence[1][0];
      const rest = line.slice(fence[0].length).trim();
      if (!fenceMarker) {
        fenceMarker = marker; // 开围栏（允许带语言信息）
      } else if (fenceMarker === marker && rest === "") {
        fenceMarker = null; // 闭围栏：同一标记且行内只有围栏符
      }
      return;
    }
    if (fenceMarker) return;

    // 去掉引用块前缀（可多层嵌套），得到引用块内部的行
    let work = line;
    let quoteDepth = 0;
    const qm = line.match(QUOTE_HEAD_RE);
    if (qm && opts.recognizeBlockquote) {
      quoteDepth = (qm[1].match(/>/g) ?? []).length;
      work = line.slice(qm[0].length);
    }

    // 1) ATX 标题（规范行，或引用块内的 ATX）。标题里带不带冒号都合法，绝不因标点丢弃。
    const am = work.match(ATX_LINE_RE);
    if (am) {
      const level = am[1].length;
      const content = (am[2] ?? "").trim();
      if (!content) {
        diagnostics.push({ line: lineNo, kind: "empty-heading", detail: "空标题行，未计入" });
        return;
      }
      const { title, bodyNo, bodyNoRaw } = splitBodyNumber(content);
      const normalized = [];
      if (quoteDepth > 0) normalized.push("blockquote-stripped");
      candidates.push(makeCandidate({
        line: lineNo,
        level,
        title,
        rawTitle: content,
        bodyNo,
        bodyNoRaw,
        source: quoteDepth > 0 ? "blockquote-atx" : "atx",
        confidence: quoteDepth > 0 ? "normal" : "high",
        quoteDepth,
        normalized,
      }));
      if (quoteDepth === 0) nearestAtxLevel = level;
      return;
    }

    // 2) 粗体整行列表项标题：事故一的五节正是这种形态（带冒号、被旧扫描当成正文列表）。
    //    边界由格式信号定死：整项被一对粗体标记包住、长度像标题、且带冒号（balanced）；
    //    粗体后面还跟着正文的（如「**参数**：见下表」）是正文标签，不提升为标题。
    if (opts.recognizeListTitles && opts.tolerance !== "strict") {
      const lm = work.match(LIST_ITEM_RE);
      if (lm) {
        const itemText = lm[3].trim();
        const bm = itemText.match(BOLD_WHOLE_RE);
        if (bm) {
          const label = bm[1].trim();
          const hasColon = COLON_RE.test(label);
          const shortEnough = label.length >= 2 && label.length <= 40;
          const accepted = shortEnough && (hasColon || opts.tolerance === "lenient");
          if (accepted) {
            const inferredLevel = Math.min(6, Math.max(1, nearestAtxLevel + 1 || 3));
            candidates.push(makeCandidate({
              line: lineNo,
              level: inferredLevel,
              levelInferred: true,
              title: label,
              rawTitle: itemText,
              source: "list-bold",
              confidence: "inferred",
              normalized: ["list-bold-promoted", "level-inferred"],
            }));
            diagnostics.push({
              line: lineNo,
              kind: "inferred-title",
              detail: `粗体列表项提升为标题（${label}），推断层级 H${inferredLevel}，已留痕待审`,
            });
          } else {
            diagnostics.push({ line: lineNo, kind: "body-bold-item", detail: `粗体列表项不像标题，按正文处理：${label.slice(0, 30)}` });
          }
        }
      }
    }
  });

  return { candidates, diagnostics };
}

// ---------------------------------------------------------------------------
// 建树：宽容路线补齐跳级占位；严格路线遇到跳级直接丢弃该节（复现事故二）
// ---------------------------------------------------------------------------
export function buildTocTree(candidates, { fillJumps = true } = {}) {
  const root = [];
  const stack = [{ level: 0, node: null, children: root }];
  const placeholders = [];
  const dropped = [];
  let phSeq = 0;

  for (const c of candidates) {
    const level = c.level;
    while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();
    const parentEntry = stack[stack.length - 1];

    if (!fillJumps && parentEntry.level !== level - 1) {
      // 严格父子关系：中间层级缺失，这一节没有合法父节点 → 整节丢弃并记录
      dropped.push({
        ...c,
        included: false,
        skipReason: `strict-tree:level-jump:expected-H${parentEntry.level + 1},got-H${level}`,
      });
      continue;
    }

    if (fillJumps && level > parentEntry.level + 1) {
      // 补齐 parent+1 .. level-1 的占位层级，真实标题挂在最后一个占位节点下
      let cursor = parentEntry;
      for (let lv = parentEntry.level + 1; lv < level; lv += 1) {
        phSeq += 1;
        const ph = {
          id: `ph-${c.line}-${lv}-${phSeq}`,
          key: `ph:${c.line}:${lv}`,
          level: lv,
          title: "",
          placeholder: true,
          synthetic: true,
          children: [],
        };
        cursor.children.push(ph);
        const entry = { level: lv, node: ph, children: ph.children };
        stack.push(entry);
        placeholders.push(ph);
        cursor = entry;
      }
    }

    const node = { ...c, children: [] };
    // 补齐循环可能把栈顶推进到最后一个占位层级，真实节点挂当前栈顶
    stack[stack.length - 1].children.push(node);
    stack.push({ level, node, children: node.children });
  }

  const numbered = numbering(root);
  const flat = [];
  const walk = (nodes, depth) => {
    for (const n of nodes) {
      if (!n.placeholder) {
        flat.push({
          id: n.id,
          key: n.key ?? null,
          line: n.line,
          level: n.level,
          declaredLevel: n.level,
          title: n.title,
          no: n.no,
          bodyNo: n.bodyNo ?? null,
          source: n.source,
          confidence: n.confidence,
          depth,
          inferred: Boolean(n.levelInferred),
        });
      }
      if (n.children?.length) walk(n.children, depth + 1);
    }
  };
  walk(numbered, 0);

  return { tree: numbered, flat, placeholders, dropped };
}

// 旧生产切分逻辑的忠实重建：只认行首（第 0 列）`#`，不认引用块/列表标题，
// 不感知代码围栏，严格父子建树（跳级整节丢失），编号按层级自生成。
// 仅用于事故复现与两条路线的对照度量。
export function legacyParse(text) {
  const src = String(text ?? "").replace(/\r\n?/g, "\n");
  const marks = [];
  const lines = src.split("\n");
  lines.forEach((line, idx) => {
    const m = line.match(/^(#{1,6})[ \t]+(.+?)\s*#*\s*$/);
    if (m) marks.push({ level: m[1].length, title: m[2].trim(), line: idx + 1 });
  });
  // 严格建树：跳级即丢
  const root = [];
  const stack = [{ level: 0, children: root }];
  const dropped = [];
  for (const m of marks) {
    while (stack.length > 1 && stack[stack.length - 1].level >= m.level) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent.level !== m.level - 1) {
      dropped.push({ ...m, reason: `level-jump:H${parent.level}->H${m.level}` });
      continue;
    }
    const node = { ...m, children: [] };
    parent.children.push(node);
    stack.push({ level: m.level, children: node.children });
  }
  const tree = numbering(root);
  // 直接遍历树取行号：被跳级丢弃的 mark 不在树里，不能按下标反查 marks
  const flat = [];
  const walkLegacy = (nodes, depth = 0) => {
    for (const n of nodes) {
      flat.push({ id: `legacy-${flat.length}`, title: n.title, no: n.no, depth, line: n.line ?? null });
      if (n.children?.length) walkLegacy(n.children, depth + 1);
    }
  };
  walkLegacy(tree);
  return { tree, flat, dropped, totalHeadings: marks.length };
}

// ---------------------------------------------------------------------------
// 主入口：解析一份文档，返回目录、跳过台账与勾稽指标
// ---------------------------------------------------------------------------
export function parseDocument(text, options = {}) {
  const strategy = options.strategy ?? "tolerant"; // tolerant | strict
  const tolerance = options.tolerance ?? (strategy === "strict" ? "strict" : "balanced");
  const fillJumps = options.fillJumps ?? strategy !== "strict";

  const { candidates, diagnostics } = extractHeadings(text, { ...options, tolerance });

  // 策略过滤：strict 路线只放行规范 ATX（引用块/粗体列表标题进跳过台账）
  const skipped = [];
  const accepted = [];
  for (const c of candidates) {
    const nonCanonical = c.source !== "atx" || c.quoteDepth > 0 || c.levelInferred;
    if (strategy === "strict" && nonCanonical) {
      skipped.push({ ...c, included: false, skipReason: `strict-policy:non-canonical:${c.source}` });
    } else {
      accepted.push(c);
    }
  }

  const built = buildTocTree(accepted, { fillJumps });
  for (const d of built.dropped) skipped.push(d);

  const tocFlat = built.flat;
  const tocCount = tocFlat.length;
  const skippedCount = skipped.length;
  const ledgerTotal = tocCount + skippedCount; // 恒等于进入台账的候选总数

  const stats = {
    candidateTotal: candidates.length,
    tocCount,
    skippedCount,
    ledgerTotal,
    placeholderCount: built.placeholders.length,
    inferredCount: tocFlat.filter((n) => n.inferred).length,
    // 漏检率（台账口径）= 被跳过的标题数 / 标题候选总数
    missRate: ledgerTotal ? skippedCount / ledgerTotal : 0,
    completeness: ledgerTotal ? tocCount / ledgerTotal : 1,
  };

  return {
    strategy,
    tolerance,
    toc: built.tree,
    flat: tocFlat,
    skipped,
    placeholders: built.placeholders,
    diagnostics,
    stats,
    // 勾稽式：目录条目 + 跳过条目 = 原文标题候选数
    invariant: { tocCount, skippedCount, ledgerTotal, holds: ledgerTotal === candidates.length },
  };
}

// 便捷别名
export const parseMarkdown = parseDocument;

// ---------------------------------------------------------------------------
// 规范校验（第二条路线：强制规范 + 校验拦截）
// 只检查“作者必须改”的格式问题；任何违规都拦截目录发布。围栏内不检查。
// ---------------------------------------------------------------------------
export function validateConformance(text, options = {}) {
  const src = String(text ?? "").replace(/\r\n?/g, "\n");
  const lines = src.split("\n");
  const violations = [];
  let fenceMarker = null;
  let prevAtx = null; // 上一个规范 ATX 标题 { level, line, title }

  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    const fence = line.match(FENCE_RE);
    if (fence) {
      const marker = fence[1][0];
      if (!fenceMarker) fenceMarker = marker;
      else fenceMarker = null;
      return;
    }
    if (fenceMarker) return;

    // 引用块内的 ATX 标题：规范要求标题行本身不能包在引用块里
    const qm = line.match(QUOTE_HEAD_RE);
    if (qm) {
      const inner = line.slice(qm[0].length);
      const am = inner.match(ATX_LINE_RE);
      if (am && (am[2] ?? "").trim()) {
        violations.push({
          code: "blockquote-heading",
          line: lineNo,
          level: am[1].length,
          title: (am[2] ?? "").trim(),
          message: `标题写在引用块里（第 ${lineNo} 行），严格解析只认标题行`,
          fix: "去掉行首的 > 引用标记，把标题恢复为普通 ATX 标题行",
        });
      }
      return;
    }

    const am = line.match(ATX_LINE_RE);
    if (am && (am[2] ?? "").trim()) {
      const level = am[1].length;
      const title = (am[2] ?? "").trim();
      if (prevAtx && level > prevAtx.level + 1) {
        violations.push({
          code: "level-jump",
          line: lineNo,
          level,
          prevLevel: prevAtx.level,
          title,
          message: `层级从 H${prevAtx.level} 跳到 H${level}（第 ${prevAtx.line} 行 → 第 ${lineNo} 行），中间缺 H${prevAtx.level + 1}..H${level - 1}`,
          fix: `补齐中间层级标题，或把本标题改为 H${prevAtx.level + 1}`,
        });
      }
      prevAtx = { level, line: lineNo, title };
      return;
    }

    // 粗体整行列表项里的“标题”：规范文档应使用 ATX 标题而不是列表项
    const lm = line.match(LIST_ITEM_RE);
    if (lm) {
      const bm = lm[3].trim().match(BOLD_WHOLE_RE);
      if (bm && COLON_RE.test(bm[1]) && bm[1].length >= 2 && bm[1].length <= 40) {
        violations.push({
          code: "list-title-as-item",
          line: lineNo,
          title: bm[1].trim(),
          message: `带冒号的标题以粗体列表项形式出现（第 ${lineNo} 行），会被行首 # 扫描当成正文列表`,
          fix: `改成 ATX 标题行，例如 “### ${bm[1].trim()}”`,
        });
      }
    }
  });

  const byCode = violations.reduce((acc, v) => {
    acc[v.code] = (acc[v.code] ?? 0) + 1;
    return acc;
  }, {});

  return {
    ok: violations.length === 0,
    blocked: violations.length > 0,
    violations,
    counts: byCode,
    authorEditActions: violations.length, // 作者负担：每条违规至少一次编辑
  };
}

// ---------------------------------------------------------------------------
// 侧边栏展开状态：目录重建后重新初始化
// ---------------------------------------------------------------------------
// 节点在树中的路径 key：`0`、`0/1`、`0/1/2`，纯由结构决定，同文两次解析一致。
// 也可传 keyOf 用业务稳定 id（如解析记录的 h<行号>）做 key。
export function pathKey(indexPath) {
  return indexPath.join("/");
}

export function collectKeys(nodes, depth = 0, path = [], out = new Map(), keyOf = null) {
  nodes.forEach((n, i) => {
    const p = [...path, i];
    out.set(keyOf ? keyOf(n, p) : pathKey(p), n);
    if (n.children?.length) collectKeys(n.children, depth + 1, p, out, keyOf);
  });
  return out;
}

// 默认展开：展开深度 < maxDepth 且有子节点的分支（占位补齐链也在其中，保证跳级节可见）。
export function defaultExpandedKeys(toc, { maxDepth = 2, keyOf = null } = {}) {
  const keys = [];
  const walk = (nodes, depth, path) => {
    nodes.forEach((n, i) => {
      const p = [...path, i];
      const k = keyOf ? keyOf(n, p) : pathKey(p);
      if (n.children?.length && depth < maxDepth) keys.push(k);
      if (n.children?.length) walk(n.children, depth + 1, p);
    });
  };
  walk(toc, 0, []);
  return keys;
}

// 按新目录重新初始化展开状态：
//   - 旧状态里在新目录仍合法的 key 保留（用户手动展开不丢）；
//   - 新目录需要默认展开的 key 补上；
//   - 旧的失效 key（章节增删后指向别处）丢弃。
export function reinitExpandedState(toc, previousKeys = [], { maxDepth = 2, keyOf = null } = {}) {
  const valid = collectKeys(toc, 0, [], new Map(), keyOf);
  const prev = new Set(previousKeys ?? []);
  const kept = [...prev].filter((k) => valid.has(k));
  const defaults = defaultExpandedKeys(toc, { maxDepth, keyOf });
  const added = defaults.filter((k) => !prev.has(k));
  const removed = [...prev].filter((k) => !valid.has(k));
  const expandedKeys = [...new Set([...kept, ...defaults])];
  return { expandedKeys, kept, added, removed };
}

// 纯数据版初始状态（无旧状态时）
export function initExpandedState(toc, options = {}) {
  return { expandedKeys: defaultExpandedKeys(toc, options) };
}

// ---------------------------------------------------------------------------
// 指标小工具：误差率（三项重点各算一次，门槛 0.2）与确定性校验
// ---------------------------------------------------------------------------
export function errorRate(errors, total) {
  if (!total) return 0;
  return errors / total;
}

// 同一份文本解析两次，目录的可序列化投影必须完全一致（确定性）
export function isDeterministic(text, options = {}) {
  const a = parseDocument(text, options);
  const b = parseDocument(text, options);
  const projection = (r) => JSON.stringify({
    flat: r.flat,
    skipped: r.skipped.map((s) => ({ line: s.line, title: s.title, reason: s.skipReason })),
    stats: r.stats,
  });
  return projection(a) === projection(b);
}
