
// 图片理解：尺寸预处理、分块、坐标归一、置信度过滤
// 长截图专用流水线：宽高比感知的切块决策 → 清晰度匹配的块尺寸 → 按最宽元素定重叠
// → 块内归一化坐标还原到原图（加偏移、乘缩放比）→ 按坐标重叠合并去重 → 确定性重放
export function preprocess(image, { maxSide = 1568, minSide = 224 } = {}) {
  const long = Math.max(image.width, image.height);
  let scale = 1;
  if (long > maxSide) scale = maxSide / long;
  else if (long < minSide) scale = minSide / long;
  return {
    width: Math.round(image.width * scale),
    height: Math.round(image.height * scale),
    scale,
    padded: long < minSide,
  };
}

// 分块：超长图要切成多个块分别识别，块之间要有重叠否则切断的物体两边都认不出
export function tile(image, { size = 512, overlap = 64 } = {}) {
  const step = Math.max(1, size - overlap);
  const out = [];
  for (let y = 0; y < image.height; y += step) {
    for (let x = 0; x < image.width; x += step) {
      out.push({ x, y, width: Math.min(size, image.width - x), height: Math.min(size, image.height - y) });
      if (x + size >= image.width) break;
    }
    if (y + size >= image.height) break;
  }
  return out;
}

// 坐标：模型返回的常是归一化坐标，要换算回原图
export function denormalize(box, image) {
  return {
    x: box.x * image.width,
    y: box.y * image.height,
    width: box.width * image.width,
    height: box.height * image.height,
  };
}

// 置信度：低于阈值的检测框不该展示，否则一堆错误标注
export function filter(detections, { min = 0.5 } = {}) {
  return detections.filter((d) => (d.score ?? 0) >= min);
}

// ---------- 几何：重叠、交并、合并 ----------

export function boxArea(box) {
  return Math.max(0, box.width) * Math.max(0, box.height);
}

export function intersectionBox(a, b) {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  const width = Math.max(0, right - x);
  const height = Math.max(0, bottom - y);
  return { x, y, width, height };
}

export function intersectionArea(a, b) {
  return boxArea(intersectionBox(a, b));
}

export function unionBox(boxes) {
  const list = boxes.filter(Boolean);
  if (!list.length) return { x: 0, y: 0, width: 0, height: 0 };
  const x = Math.min(...list.map((b) => b.x));
  const y = Math.min(...list.map((b) => b.y));
  const right = Math.max(...list.map((b) => b.x + b.width));
  const bottom = Math.max(...list.map((b) => b.y + b.height));
  return { x, y, width: right - x, height: bottom - y };
}

// IoU：两个框重合程度的通用度量
export function iou(a, b) {
  const inter = intersectionArea(a, b);
  const union = boxArea(a) + boxArea(b) - inter;
  return union > 0 ? inter / union : 0;
}

// 重叠强度：交集占较小框面积的比例。
// 完全重复的框为 1；一个框被另一个包含（跨块碎片拼合的典型形态）也接近 1；
// 仅在边上相接（无交集）为 0。碎片拼合用它比 IoU 更稳：
// 两半表格面积悬殊时 IoU 会被并集稀释，而小碎片本就完全落在大框内。
export function overlapStrength(a, b) {
  const inter = intersectionArea(a, b);
  const smaller = Math.min(boxArea(a), boxArea(b));
  return smaller > 0 ? inter / smaller : 0;
}

export function roundBox(box, digits = 0) {
  const f = 10 ** digits;
  const r = (v) => Math.round(v * f) / f;
  return { x: r(box.x), y: r(box.y), width: r(box.width), height: r(box.height) };
}

// ---------- 长图诊断：不能只看图片大小，还要看宽高比和缩放后短边清晰度 ----------

// 高宽比（长边 / 短边），长截图常在 10~20 之间
export function aspectRatio(image) {
  return Math.max(image.width, image.height) / Math.min(image.width, image.height);
}

// 整图等比缩放到 maxSide 后，短边还剩多少像素。
// 十几比一的长图缩完后短边只有几十个像素，文字必然糊成一团。
export function fittedShortSide(image, { maxSide = 1568 } = {}) {
  const fitted = preprocess(image, { maxSide });
  return Math.min(fitted.width, fitted.height);
}

// 文字经缩放后的像素高度：清晰度需求要落在这个量上，而不是笼统的「图片够大」
export function projectedTextHeight(textHeight, scale) {
  return textHeight * scale;
}

// 是否需要切块。两个独立判据任一成立即切：
// 1) 宽高比过大（只按图片像素大小/长边决定会漏掉这类长图——反例）；
// 2) 整图缩放后短边或文字高度跌破可读下限。
export function decideTiling(image, {
  maxAspect = 4,
  maxSide = 1568,
  minShortSide = 256,
  textHeight = 28,
  minTextHeight = 16,
} = {}) {
  const aspect = aspectRatio(image);
  const fitted = preprocess(image, { maxSide });
  const shortAfterFit = Math.min(fitted.width, fitted.height);
  const textAfterFit = projectedTextHeight(textHeight, fitted.scale);
  const byAspect = aspect > maxAspect;
  const byShortSide = shortAfterFit < minShortSide;
  const byClarity = textAfterFit < minTextHeight;
  const tile = byAspect || byShortSide || byClarity;
  const reasons = [];
  if (byAspect) reasons.push(`aspect=${aspect.toFixed(1)}>${maxAspect}`);
  if (byShortSide) reasons.push(`shortSideAfterFit=${shortAfterFit}<${minShortSide}`);
  if (byClarity) reasons.push(`textAfterFit=${textAfterFit.toFixed(1)}px<${minTextHeight}px`);
  return {
    tile,
    aspect,
    scale: fitted.scale,
    fitted: { width: fitted.width, height: fitted.height },
    shortAfterFit,
    textAfterFit,
    byAspect,
    byShortSide,
    byClarity,
    reason: tile ? reasons.join('; ') : '整图缩放后仍清晰，单块即可',
  };
}

// ---------- 切块尺寸与重叠：尺寸匹配清晰度，重叠由最宽元素定 ----------

// 清晰度约束解出的块边长上限：
// 块送模时若长边超过 modelMaxSide 会被等比缩小，要求缩小后的文字仍 ≥ minTextHeight：
//   textHeight * modelMaxSide / size >= minTextHeight
//   => size <= textHeight * modelMaxSide / minTextHeight
export function claritySizeLimit({
  modelMaxSide = 1568,
  textHeight = 28,
  minTextHeight = 16,
} = {}) {
  return (textHeight * modelMaxSide) / minTextHeight;
}

// 块尺寸：在清晰度上限内取「上下文 / 清晰度」的折中锚点 preferred。
// 块大则上下文完整但送模缩放多、清晰度低；块小则反之。
export function chooseChunkSize(image = {}, {
  preferred = 1024,
  minSize = 512,
  maxSize = 1536,
  modelMaxSide = 1568,
  textHeight = 28,
  minTextHeight = 16,
} = {}) {
  const limit = claritySizeLimit({ modelMaxSide, textHeight, minTextHeight });
  const cap = Math.min(maxSize, limit);
  return Math.max(minSize, Math.min(preferred, cap));
}

// 单个元素沿切块轴的跨度（竖切条带沿 y，横切条带沿 x）
export function elementSpan(element, axis = 'y') {
  return axis === 'y' ? element.height : element.width;
}

export function maxElementSpan(elements = [], axis = 'y') {
  return elements.reduce((m, e) => Math.max(m, elementSpan(e, axis) || 0), 0);
}

// 重叠宽度 = 最宽（沿切块轴跨度最大）的单个元素。
// 只要重叠 ≥ 任一元素的跨度，任意元素都至少被一个块完整包含，不会被切口劈成两半。
export function overlapForElements(elements = [], { axis = 'y' } = {}) {
  return Math.ceil(maxElementSpan(elements, axis));
}

// 一维滑动窗口切块：步长 step = size - overlap
export function planAxis(length, { size = 1024, overlap = 128 } = {}) {
  if (!(size > 0)) throw new Error('planAxis: size 必须为正数');
  const safeOverlap = Math.max(0, Math.min(overlap, size - 1));
  const step = size - safeOverlap;
  const intervals = [];
  for (let start = 0; start < length; start += step) {
    const len = Math.min(size, length - start);
    intervals.push({ start, end: start + len, length: len });
    if (start + size >= length) break;
  }
  return { size, overlap: safeOverlap, step, count: intervals.length, intervals };
}

// 长图切块总规划：沿长边切成通宽（或通高）条带。
// 返回的 tile 几何一律在【原图坐标】空间；坐标还原见 mapChunkBox。
export function planLongImage(image, options = {}) {
  const axis = options.axis ?? (image.height >= image.width ? 'y' : 'x');
  const length = axis === 'y' ? image.height : image.width;
  let size = options.size ?? chooseChunkSize(image, options);
  let overlap = options.overlap;
  if (overlap === undefined || overlap === null) {
    // 没有显式给重叠时：取经验下限（与 tile() 的 12.5% 惯例一致）和最宽元素跨度的较大者
    const floor = options.defaultOverlap ?? Math.round(size / 8);
    overlap = Math.max(floor, options.elements ? overlapForElements(options.elements, { axis }) : 0);
  }
  // 重叠必须小于块尺寸（步长为正）；若最宽元素比块还大，放大块把它完整容纳
  let sizeAdjusted = false;
  if (overlap >= size) {
    size = overlap + (options.minStep ?? 256);
    sizeAdjusted = true;
  }
  const plan = planAxis(length, { size, overlap });
  const tiles = plan.intervals.map((it, i) => (axis === 'y'
    ? { id: i, index: i, x: 0, y: it.start, width: image.width, height: it.length }
    : { id: i, index: i, x: it.start, y: 0, width: it.length, height: image.height }));
  // 经验式：块数 ≈ 图片边长 / 步长（精确值为 plan.count）
  const approximateCount = length / plan.step;
  return {
    axis,
    size: plan.size,
    overlap: plan.overlap,
    step: plan.step,
    count: plan.count,
    approximateCount,
    sizeAdjusted,
    tiles,
  };
}

// 切块送模前的视图尺寸：只在超过模型上限时缩小（放大不增加信息，不做）。
// 归一化坐标相对视图；等比缩放不改变归一化比例，所以还原时直接用切块原尺寸即可。
export function tileView(tile, { maxSide = 1568 } = {}) {
  const long = Math.max(tile.width, tile.height);
  const scale = long > maxSide ? maxSide / long : 1;
  return { width: Math.round(tile.width * scale), height: Math.round(tile.height * scale), scale };
}

// ---------- 坐标换算：块内归一化 → 原图坐标 ----------

// 叙事中的换算顺序，一步都不能漏：
//   1) box.x * chunk.width        归一化坐标 → 切块像素坐标（相对于模型看到的那块）
//   2) + chunk.x                  加上切块在工作图中的偏移 → 工作图全局坐标
//   3) * scale                    乘以「工作图 → 原图」的还原缩放比 → 原图坐标
// 没有整图缩放时 scale = 1；若切块几何定义在 preprocess 缩放后的工作图上，
// scale 取 1 / preprocess.scale（原图边长 / 工作图边长）。
export function mapChunkBox(box, chunk, scale = 1) {
  if (!box) return { x: 0, y: 0, width: 0, height: 0 };
  return {
    x: (box.x * chunk.width + chunk.x) * scale,
    y: (box.y * chunk.height + chunk.y) * scale,
    width: box.width * chunk.width * scale,
    height: box.height * chunk.height * scale,
  };
}

// ---------- 合并：按坐标是否重叠去重 / 拼合跨块碎片 ----------

// 贪心聚类：按分数（确定性地再按坐标、标签）排序，
// 与已有簇的合并框重叠强度达到阈值且标签一致则并入，否则新开一簇。
// 同一内容在重叠带里被两块各描述一次 → 合成一簇、只留一条；
// 同一张表被切口切成的两个碎片 → 重叠后并成完整外接框。
export function mergeDetections(detections = [], {
  minOverlap = 0.3,
  sameLabel = true,
} = {}) {
  const ordered = [...detections].sort((a, b) => {
    const sa = a.score ?? 0;
    const sb = b.score ?? 0;
    if (sb !== sa) return sb - sa;
    const ay = a.box?.y ?? 0;
    const by = b.box?.y ?? 0;
    if (ay !== by) return ay - by;
    const ax = a.box?.x ?? 0;
    const bx = b.box?.x ?? 0;
    if (ax !== bx) return ax - bx;
    return String(a.label ?? '').localeCompare(String(b.label ?? ''));
  });

  const clusters = [];
  for (const d of ordered) {
    const box = d.box ?? d;
    let target = null;
    for (const c of clusters) {
      if (sameLabel && c.label !== (d.label ?? null)) continue;
      if (overlapStrength(c.box, box) >= minOverlap) { target = c; break; }
    }
    const text = d.text ?? d.description;
    if (!target) {
      clusters.push({
        label: d.label ?? null,
        box: { ...box },
        score: d.score ?? 0,
        sources: 1,
        texts: text == null || text === '' ? [] : [String(text)],
      });
    } else {
      target.box = unionBox([target.box, box]);
      target.score = Math.max(target.score, d.score ?? 0);
      target.sources += 1;
      if (text != null && text !== '' && !target.texts.includes(String(text))) {
        target.texts.push(String(text));
      }
    }
  }

  return clusters.map((c) => ({
    label: c.label,
    box: roundBox(c.box, 3),
    score: c.score,
    sources: c.sources,
    text: c.texts.length ? c.texts.join(' | ') : undefined,
    texts: c.texts,
  }));
}

// ---------- 两种切块路线对照：固定尺寸 vs 按内容结构 ----------

// 成本为归一化值（0~1，越低越省）；完整度为「元素被完整保留在某块内」的比例
export const TILING_STRATEGIES = {
  'fixed-overlap': {
    id: 'fixed-overlap',
    name: '固定尺寸 + 重叠切块',
    implementationCost: 0.2,
    effortDays: 1,
    needsStructureRecognition: false,
    completenessEstimate: 0.9,
    note: '只靠几何，实现最简单；重叠按最宽元素设定即可保证不切断，代价是少量重复识别',
  },
  structure: {
    id: 'structure',
    name: '按内容结构切块',
    implementationCost: 0.75,
    effortDays: 3,
    needsStructureRecognition: true,
    completenessEstimate: 0.98,
    note: '先识别文本块/表格/标题再在间隙下刀，切得准；但多一个结构识别阶段，其错误会传导，且要处理超大块回退',
  },
};

// 结构切块：在已知版面块（来自结构识别）之间的空白中点下刀，
// 切口不穿过任何已知元素；返回的条带即切块方案。
export function planStructureTiles(image, blocks = [], { axis } = {}) {
  const ax = axis ?? (image.height >= image.width ? 'y' : 'x');
  const length = ax === 'y' ? image.height : image.width;
  const pos = (b) => (ax === 'y' ? b.y : b.x);
  const span = (b) => (ax === 'y' ? b.height : b.width);
  const sorted = [...blocks]
    .map((b) => ({ s: pos(b), e: pos(b) + span(b), block: b }))
    .sort((a, b) => a.s - b.s || a.e - b.e);

  const cuts = [0];
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const gapStart = sorted[i].e;
    const gapEnd = sorted[i + 1].s;
    if (gapEnd > gapStart) cuts.push(Math.floor((gapStart + gapEnd) / 2));
  }
  cuts.push(length);

  const intervals = [];
  for (let i = 0; i < cuts.length - 1; i += 1) {
    const start = cuts[i];
    const end = cuts[i + 1];
    if (end > start) intervals.push({ start, end, length: end - start });
  }
  const oversized = sorted.filter((it) => it.e - it.s > 1024).map((it) => it.block);
  const tiles = intervals.map((it, i) => (ax === 'y'
    ? { id: i, index: i, x: 0, y: it.start, width: image.width, height: it.length, cut: 'structure-gap' }
    : { id: i, index: i, x: it.start, y: 0, width: it.length, height: image.height, cut: 'structure-gap' }));
  return { axis: ax, count: tiles.length, tiles, cuts, oversized };
}

// 完整度度量：每个元素是否至少被一个切块完整包含（沿切块轴判定；条带横跨另一整轴）
export function measurePlan(image, plan, elements = [], { eps = 0.5 } = {}) {
  const axis = plan.axis ?? (image.height >= image.width ? 'y' : 'x');
  const tileInterval = (t) => (axis === 'y' ? { s: t.y, e: t.y + t.height } : { s: t.x, e: t.x + t.width });
  const contained = [];
  const cut = [];
  for (const el of elements) {
    const es = axis === 'y' ? el.y : el.x;
    const ee = es + elementSpan(el, axis);
    const ok = plan.tiles.some((t) => {
      const ti = tileInterval(t);
      return ti.s - eps <= es && ee <= ti.e + eps;
    });
    (ok ? contained : cut).push(el);
  }
  return { total: elements.length, contained: contained.length, cut: cut.length, completeness: elements.length ? contained.length / elements.length : 1 };
}

// 两条路线各算一次成本与完整度，按加权得分排序（完整度权重 0.6、成本 0.4），选出一个。
// 默认场景下固定+重叠凭低成本胜出；只有结构法的完整度优势超过约 37 个百分点时才反超。
export function compareTilingStrategies({ image, elements = [], fixedOptions = {}, weights = { completeness: 0.6, cost: 0.4 } } = {}) {
  const fixedPlan = image ? planLongImage(image, { elements, ...fixedOptions }) : null;
  const structurePlan = image && elements.length ? planStructureTiles(image, elements) : null;
  const fixedMeasure = fixedPlan && elements.length ? measurePlan(image, fixedPlan, elements) : null;
  const structureMeasure = structurePlan && elements.length ? measurePlan(image, structurePlan, elements) : null;

  const rows = [TILING_STRATEGIES['fixed-overlap'], TILING_STRATEGIES.structure].map((p) => {
    const measured = p.id === 'fixed-overlap' ? fixedMeasure : structureMeasure;
    const completeness = measured ? measured.completeness : p.completenessEstimate;
    const score = weights.completeness * completeness + weights.cost * (1 - p.implementationCost);
    return {
      id: p.id,
      name: p.name,
      implementationCost: p.implementationCost,
      effortDays: p.effortDays,
      needsStructureRecognition: p.needsStructureRecognition,
      completeness,
      measured: Boolean(measured),
      score: Math.round(score * 1000) / 1000,
      note: p.note,
    };
  });
  rows.sort((a, b) => b.score - a.score || a.implementationCost - b.implementationCost || a.id.localeCompare(b.id));
  rows.forEach((r, i) => { r.rank = i + 1; });
  return {
    weights,
    rows,
    chosen: rows[0].id,
    fixedPlan,
    structurePlan,
    fixedMeasure,
    structureMeasure,
  };
}

export function chooseTilingStrategy(input) {
  const result = compareTilingStrategies(input);
  return result.rows[0];
}

// ---------- 端到端流水线 ----------

// 对一张长图跑完整流程。recognize 是注入的识别器：
//   recognize({ image, tile, view, plan }) => [{ label, score, box: 归一化框(相对于 view/切块), text? }]
// 流水线本身完全确定（无随机、排序有全序键），同一图片 + 同一确定性识别器重放结果深相等。
export async function recognizeLongImage(image, recognize, options = {}) {
  const plan = planLongImage(image, options);
  const all = [];
  const tileReports = [];
  for (const tile of plan.tiles) {
    const view = tileView(tile, options.view ?? {});
    const detections = await recognize({ image, tile, view, plan });
    const mapped = (detections ?? []).map((d) => ({
      ...d,
      // 叙事公式：归一化 → 切块像素 → 加块偏移 → 乘还原缩放比
      box: mapChunkBox(d.box, tile, options.restoreScale ?? 1),
    }));
    all.push(...mapped);
    tileReports.push({ tileId: tile.id, x: tile.x, y: tile.y, width: tile.width, height: tile.height, view, rawCount: mapped.length });
  }
  const detections = mergeDetections(all, options.merge ?? {});
  return {
    image: { width: image.width, height: image.height },
    plan,
    tileReports,
    rawCount: all.length,
    detections,
  };
}

// 语义别名：便于按不同命名习惯调用同一套实现
export { planLongImage as planTiles };
export { mapChunkBox as remapChunkBox };
export { mergeDetections as deduplicateDetections };
export { recognizeLongImage as analyzeLongImage };
