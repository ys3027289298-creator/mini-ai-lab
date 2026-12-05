
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  preprocess, tile, denormalize, filter,
  aspectRatio, decideTiling, projectedTextHeight,
  chooseChunkSize, claritySizeLimit, overlapForElements, maxElementSpan,
  planAxis, planLongImage, tileView, mapChunkBox,
  iou, intersectionArea, overlapStrength, mergeDetections,
  planStructureTiles, measurePlan,
  compareTilingStrategies, chooseTilingStrategy,
  recognizeLongImage,
} from '../src/vision.mjs';

// ---------- 既有基础能力（保持不变） ----------

test('过大图缩小', () => {
  const r = preprocess({ width: 3136, height: 1568 });
  assert.equal(r.width, 1568);
});
test('过小图放大', () => {
  const r = preprocess({ width: 100, height: 100 });
  assert.equal(r.width, 224);
});
test('合适尺寸不变', () => {
  assert.equal(preprocess({ width: 800, height: 600 }).scale, 1);
});
test('放大时标记补边', () => {
  assert.equal(preprocess({ width: 100, height: 100 }).padded, true);
});
test('切块不为空', () => {
  assert.ok(tile({ width: 2000, height: 2000 }).length > 1);
});
test('块大小不超过限制', () => {
  const t = tile({ width: 2000, height: 1000 }, { size: 512 });
  assert.ok(t.every((x) => x.width <= 512 && x.height <= 512));
});
test('相邻块有重叠', () => {
  const t = tile({ width: 2000, height: 1000 }, { size: 512, overlap: 64 });
  assert.ok(t[1].x - t[0].x < 512);
});
test('小图只需一块', () => {
  assert.equal(tile({ width: 300, height: 300 }).length, 1);
});
test('归一化坐标还原', () => {
  const r = denormalize({ x: 0.5, y: 0.5, width: 0.25, height: 0.25 }, { width: 800, height: 600 });
  assert.deepEqual([r.x, r.y, r.width], [400, 300, 200]);
});
test('低置信度被过滤', () => {
  assert.equal(filter([{ score: 0.3 }, { score: 0.9 }]).length, 1);
});
test('阈值可调', () => {
  assert.equal(filter([{ score: 0.3 }], { min: 0.2 }).length, 1);
});
test('无分数视为零', () => {
  assert.equal(filter([{}]).length, 0);
});

// ---------- 长截图场景夹具 ----------
// 一张 1080×12800 的手机长截图，高宽比 11.9（十几比一）。
// 场景里埋了叙事中的四个内容：开头、原本被漏掉的中段段落、
// 一张横跨切块边界的表格（最宽元素，跨度 256）、页脚。
const LONG_IMAGE = { width: 1080, height: 12800 };
const SCENE_ELEMENTS = [
  { id: 'intro', label: 'text', x: 80, y: 160, width: 920, height: 100, text: '首页标题与说明', score: 0.97 },
  { id: 'middle', label: 'text', x: 80, y: 6200, width: 920, height: 80, text: '中间关键段落：季度增长 37%', score: 0.96 },
  { id: 'table', label: 'table', x: 60, y: 6832, width: 960, height: 256, text: '季度数据表', score: 0.95 },
  { id: 'footer', label: 'text', x: 80, y: 12480, width: 920, height: 100, text: '页脚备注', score: 0.94 },
];

// 确定性的「模拟视觉模型」：只能看到发给它的切块，返回切块内可见内容
// （按切块边界裁剪）的归一化坐标；并按送模缩放模拟文字清晰度门槛。
function clipToTile(el, t) {
  const x = Math.max(el.x, t.x);
  const y = Math.max(el.y, t.y);
  const right = Math.min(el.x + el.width, t.x + t.width);
  const bottom = Math.min(el.y + el.height, t.y + t.height);
  const width = right - x;
  const height = bottom - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

function sceneRecognizer(elements) {
  return async ({ tile: t, view }) => {
    const out = [];
    for (const el of elements) {
      const clip = clipToTile(el, t);
      if (!clip) continue;
      // 缩到模型输入后文字低于 16px 视为糊到读不出（模拟整图缩放漏掉中段）
      if (projectedTextHeight(el.textHeight ?? 28, view.scale) < 16) continue;
      out.push({
        label: el.label,
        score: el.score ?? 0.9,
        text: el.text,
        box: {
          x: (clip.x - t.x) / t.width,
          y: (clip.y - t.y) / t.height,
          width: clip.width / t.width,
          height: clip.height / t.height,
        },
      });
    }
    return out;
  };
}

// ---------- 1) 预处理诊断：等比缩放对长图不合适 ----------

test('十几比一的长图整图缩到 1024 后短边只剩几十个像素', () => {
  const fitted = preprocess(LONG_IMAGE, { maxSide: 1024 });
  assert.equal(fitted.scale, 0.08);
  assert.equal(fitted.width, 86);
  assert.equal(fitted.height, 1024);
  assert.ok(Math.min(fitted.width, fitted.height) >= 40);
  assert.ok(Math.min(fitted.width, fitted.height) <= 120);
});

test('缩放后正文文字只剩 2px 出头，糊成一团', () => {
  const fitted = preprocess(LONG_IMAGE, { maxSide: 1024 });
  const textPx = projectedTextHeight(28, fitted.scale);
  assert.ok(textPx < 4);
  assert.ok(textPx < 16); // 低于可读门槛
});

test('切块决策同时看宽高比与清晰度，不只看图片大小', () => {
  const d = decideTiling(LONG_IMAGE, { maxSide: 1024 });
  assert.equal(d.tile, true);
  assert.ok(d.aspect > 10 && d.aspect < 20);
  assert.ok(d.byAspect && d.byClarity);
});

test('反例：2000×2000 正方形虽大，缩放后短边 1568 仍清晰，不必切', () => {
  const d = decideTiling({ width: 2000, height: 2000 });
  assert.equal(aspectRatio({ width: 2000, height: 2000 }), 1);
  assert.equal(d.shortAfterFit, 1568);
  assert.equal(d.tile, false);
  // 显式要求切块时几何上仍然可用
  assert.ok(tile({ width: 2000, height: 2000 }).length > 1);
});

test('反例：像素总量不大但宽高比极端的图也必须切', () => {
  const d = decideTiling({ width: 120, height: 1800 });
  assert.equal(d.tile, true);
  assert.ok(d.byAspect);
});

// ---------- 2) 切块尺寸匹配清晰度需求 ----------

test('默认清晰度折中给出 1024 的块尺寸', () => {
  assert.equal(chooseChunkSize(LONG_IMAGE), 1024);
});

test('清晰度约束越苛刻，块尺寸上限越小', () => {
  const loose = claritySizeLimit({ textHeight: 28, minTextHeight: 16, modelMaxSide: 1568 });
  assert.ok(loose > 1536);
  const strict = chooseChunkSize({}, { textHeight: 12, minTextHeight: 24, preferred: 1024, maxSize: 2048 });
  assert.equal(strict, 784); // 12*1568/24 = 784
});

test('切块视图对 1080×1024 条带不做缩小，文字保持原像素', () => {
  const v = tileView({ x: 0, y: 0, width: 1080, height: 1024 });
  assert.equal(v.scale, 1);
  assert.equal(v.width, 1080);
  assert.equal(projectedTextHeight(28, v.scale), 28);
});

// ---------- 3) 重叠由最宽元素定；块数公式 ----------

test('重叠宽度等于最宽单个元素的跨度', () => {
  assert.equal(maxElementSpan(SCENE_ELEMENTS, 'y'), 256);
  assert.equal(overlapForElements(SCENE_ELEMENTS, { axis: 'y' }), 256);
  assert.equal(overlapForElements([{ width: 300, height: 100 }, { width: 10, height: 480 }], { axis: 'x' }), 300);
});

test('规划出 size=1024 overlap=256 step=768 且块数 17', () => {
  const p = planLongImage(LONG_IMAGE, { elements: SCENE_ELEMENTS });
  assert.equal(p.axis, 'y');
  assert.equal(p.size, 1024);
  assert.equal(p.overlap, 256);
  assert.equal(p.step, 768);
  assert.equal(p.count, 17);
  assert.equal(p.tiles.length, 17);
});

test('块数经验式 ≈ 边长/步长，与精确块数误差不超过两成', () => {
  const p = planLongImage(LONG_IMAGE, { elements: SCENE_ELEMENTS });
  assert.ok(Math.abs(p.approximateCount - 12800 / 768) < 1e-9);
  const err = Math.abs(p.approximateCount - p.count) / p.count;
  assert.ok(err <= 0.2, `approx error ${err}`);
});

test('重叠规则保证每个元素至少被一个块完整包含', () => {
  const p = planLongImage(LONG_IMAGE, { elements: SCENE_ELEMENTS });
  const m = measurePlan(LONG_IMAGE, p, SCENE_ELEMENTS);
  assert.equal(m.total, 4);
  assert.equal(m.contained, 4);
  assert.equal(m.completeness, 1);
});

test('planAxis 步长等于块尺寸减重叠且末块钳制到边界', () => {
  const p = planAxis(2000, { size: 512, overlap: 64 });
  assert.equal(p.step, 448);
  assert.equal(p.count, 5); // 0,448,896,1344,1792(末块 208)
  assert.equal(p.intervals.at(-1).length, 208);
});

// ---------- 4) 坐标换算：加块偏移再乘缩放比 ----------

test('块内归一化坐标 → 工作图偏移 → 乘还原缩放比 → 原图坐标', () => {
  const r = mapChunkBox(
    { x: 0.25, y: 0.5, width: 0.5, height: 0.25 },
    { x: 200, y: 400, width: 512, height: 512 },
    2, // 工作图是原图的一半，还原乘 2
  );
  assert.deepEqual([r.x, r.y, r.width, r.height], [656, 1312, 512, 256]);
});

test('漏掉偏移或漏掉缩放任一步，框位置都会偏', () => {
  const box = { x: 0.25, y: 0.5, width: 0.5, height: 0.25 };
  const chunk = { x: 200, y: 400, width: 512, height: 512 };
  const correct = mapChunkBox(box, chunk, 2);
  const noOffset = mapChunkBox(box, { x: 0, y: 0, width: 512, height: 512 }, 2);
  const noScale = mapChunkBox(box, chunk, 1);
  assert.deepEqual([noOffset.x, noOffset.y], [256, 512]);
  assert.deepEqual([noScale.x, noScale.y], [328, 656]);
  assert.notDeepEqual(correct, noOffset);
  assert.notDeepEqual(correct, noScale);
});

test('无缩放无偏移时等价于按切块尺寸反归一化', () => {
  const r = mapChunkBox({ x: 0, y: 0, width: 1, height: 1 }, { x: 10, y: 20, width: 100, height: 200 }, 1);
  assert.deepEqual([r.x, r.y, r.width, r.height], [10, 20, 100, 200]);
});

// ---------- 5) 合并去重 / 碎片拼合 ----------

test('几何度量：IoU 与重叠强度', () => {
  const a = { x: 0, y: 0, width: 100, height: 100 };
  const b = { x: 50, y: 0, width: 100, height: 100 };
  assert.equal(intersectionArea(a, b), 5000);
  assert.ok(Math.abs(iou(a, b) - 5000 / 15000) < 1e-9);
  assert.equal(overlapStrength(a, b), 0.5);
  assert.equal(overlapStrength({ x: 0, y: 0, width: 100, height: 100 }, { x: 10, y: 10, width: 10, height: 10 }), 1);
  assert.equal(overlapStrength({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 10, height: 10 }), 0);
});

test('合并：重叠带里的完全重复只留一条并计数', () => {
  const merged = mergeDetections([
    { label: 'text', score: 0.9, box: { x: 80, y: 6200, width: 920, height: 80 }, text: '同一段被两块描述' },
    { label: 'text', score: 0.9, box: { x: 80, y: 6200, width: 920, height: 80 }, text: '同一段被两块描述' },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].sources, 2);
  assert.equal(merged[0].text, '同一段被两块描述');
});

test('合并：跨块碎片按重叠拼成完整表格外接框', () => {
  const merged = mergeDetections([
    { label: 'table', score: 0.95, box: { x: 60, y: 6832, width: 960, height: 256 } },
    { label: 'table', score: 0.95, box: { x: 60, y: 6912, width: 960, height: 176 } },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].sources, 2);
  assert.deepEqual(
    [merged[0].box.x, merged[0].box.y, merged[0].box.width, merged[0].box.height],
    [60, 6832, 960, 256],
  );
});

test('合并：不相交的两个表保持两条，不同标签不混并', () => {
  const merged = mergeDetections([
    { label: 'table', score: 0.9, box: { x: 0, y: 0, width: 100, height: 100 } },
    { label: 'table', score: 0.9, box: { x: 0, y: 200, width: 100, height: 100 } },
    { label: 'text', score: 0.9, box: { x: 0, y: 0, width: 100, height: 100 } },
  ]);
  assert.equal(merged.length, 3);
});

// ---------- 6) 端到端：无重叠的失败复现 → 重叠+去重的修复 ----------

test('复现故障：无重叠时横跨接缝的表格变成两个不完整碎片', async () => {
  const image = { width: 1080, height: 4096 };
  const elements = [{ id: 't', label: 'table', x: 60, y: 2000, width: 960, height: 200, text: '跨块表', score: 0.95 }];
  const r = await recognizeLongImage(image, sceneRecognizer(elements), { size: 1024, overlap: 0 });
  const tables = r.detections.filter((d) => d.label === 'table');
  assert.equal(tables.length, 2); // 合并不了：两碎片只在接缝处相接，交集为 0
  assert.deepEqual(tables.map((t) => t.box.y).sort((a, b) => a - b), [2000, 2048]);
  assert.ok(tables.every((t) => t.box.height < 200));
});

test('端到端修复：中段被读到、跨块表复原、重复去重、重放一致', async () => {
  const opts = { elements: SCENE_ELEMENTS };
  const run = () => recognizeLongImage(LONG_IMAGE, sceneRecognizer(SCENE_ELEMENTS), opts);
  const r1 = await run();
  const r2 = await run();

  // 重放确定性：同一长图两次结果深相等
  assert.deepEqual(r1.detections, r2.detections);
  assert.deepEqual(r1.plan, r2.plan);

  // 7 个原始块内检测（中段段与页脚各被两个块看到，表格有完整+碎片两份）
  assert.equal(r1.rawCount, 7);
  // 合并后 4 个内容对象
  assert.equal(r1.detections.length, 4);

  const allText = r1.detections.map((d) => d.text ?? '').join(' / ');
  assert.ok(allText.includes('季度增长 37%')); // 原本完全没提到的中段

  const table = r1.detections.find((d) => d.label === 'table');
  assert.deepEqual(
    [table.box.x, table.box.y, table.box.width, table.box.height],
    [60, 6832, 960, 256], // 碎片并回原图中的完整表格
  );
  assert.equal(table.sources, 2);

  const middle = r1.detections.find((d) => (d.text ?? '').includes('37%'));
  assert.equal(middle.sources, 2); // 重叠带里被两块各描述一次
  assert.equal(middle.text, '中间关键段落：季度增长 37%'); // 文本只保留一条

  const footer = r1.detections.find((d) => (d.text ?? '').includes('页脚'));
  assert.deepEqual([footer.box.y, footer.box.height], [12480, 100]);
  assert.equal(footer.sources, 2);

  // 坐标全部落在原图范围内，没有偏到画布外
  for (const d of r1.detections) {
    assert.ok(d.box.x >= 0 && d.box.y >= 0);
    assert.ok(d.box.x + d.box.width <= LONG_IMAGE.width + 1);
    assert.ok(d.box.y + d.box.height <= LONG_IMAGE.height + 1);
  }
});

// ---------- 7) 两种切块路线对照：成本与完整度各算一次，排序选择 ----------

test('结构切块在元素间隙下刀，不切断任何元素', () => {
  const p = planStructureTiles(LONG_IMAGE, SCENE_ELEMENTS);
  const m = measurePlan(LONG_IMAGE, p, SCENE_ELEMENTS);
  assert.equal(m.cut, 0);
  assert.equal(m.completeness, 1);
  assert.ok(p.count >= 4);
  assert.ok(p.cuts.every((c) => c >= 0 && c <= LONG_IMAGE.height));
});

test('固定尺寸+重叠 vs 按内容结构：成本与完整度排序后选固定+重叠', () => {
  const cmp = compareTilingStrategies({ image: LONG_IMAGE, elements: SCENE_ELEMENTS });
  assert.equal(cmp.fixedMeasure.completeness, 1);
  assert.equal(cmp.structureMeasure.completeness, 1);
  const fixed = cmp.rows.find((r) => r.id === 'fixed-overlap');
  const structure = cmp.rows.find((r) => r.id === 'structure');
  assert.ok(fixed.implementationCost < structure.implementationCost);
  assert.ok(fixed.effortDays < structure.effortDays);
  assert.equal(structure.needsStructureRecognition, true);
  assert.equal(fixed.needsStructureRecognition, false);
  assert.ok(structure.completeness >= fixed.completeness);
  assert.equal(cmp.chosen, 'fixed-overlap');
  assert.equal(cmp.rows[0].id, 'fixed-overlap');

  const picked = chooseTilingStrategy({ image: LONG_IMAGE, elements: SCENE_ELEMENTS });
  assert.equal(picked.id, 'fixed-overlap');
});

test('无场景度量时也能用经验值排序给出选择', () => {
  const cmp = compareTilingStrategies();
  assert.equal(cmp.chosen, 'fixed-overlap');
  assert.ok(cmp.rows[1].completeness > cmp.rows[0].completeness); // 结构法完整度上限更高
});
