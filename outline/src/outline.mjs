
// 大纲：层级构建、编号、深度限制、扁平化
export function build(marks) {
  const root = [];
  const stack = [{ level: 0, children: root }];
  for (const m of marks) {
    const node = { ...m, children: [] };
    // 层级跳级要补齐，否则三级的标题会挂到一级下面
    while (stack.length > 1 && stack[stack.length - 1].level >= m.level) stack.pop();
    stack[stack.length - 1].children.push(node);
    stack.push({ level: m.level, children: node.children });
  }
  return root;
}

// 编号：按层级用点分隔，跳过的层级不占号
export function numbering(nodes, prefix = "") {
  return nodes.map((n, i) => {
    const no = prefix ? `${prefix}.${i + 1}` : String(i + 1);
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
