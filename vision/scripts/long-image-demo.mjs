// 长截图识别流水线演示：复现题述场景的完整链路。
// 运行：node vision/scripts/long-image-demo.mjs
// 不依赖任何第三方库或真实图片——用几何场景 + 确定性模拟识别器代替视觉模型，
// 因此同一张「长图」重放两次结果必然一致。
import {
  decideTiling, preprocess, projectedTextHeight,
  planLongImage, overlapForElements, mapChunkBox,
  compareTilingStrategies, recognizeLongImage,
} from '../src/vision.mjs';

const image = { width: 1080, height: 12800 }; // 高宽比 11.9:1
const elements = [
  { id: 'intro', label: 'text', x: 80, y: 160, width: 920, height: 100, text: '首页标题与说明', score: 0.97 },
  { id: 'middle', label: 'text', x: 80, y: 6200, width: 920, height: 80, text: '中间关键段落：季度增长 37%', score: 0.96 },
  { id: 'table', label: 'table', x: 60, y: 6832, width: 960, height: 256, text: '季度数据表', score: 0.95 },
  { id: 'footer', label: 'text', x: 80, y: 12480, width: 920, height: 100, text: '页脚备注', score: 0.94 },
];

// 确定性模拟模型：只看得到发给它的切块，按切块边界裁剪「真值元素」，
// 返回相对于切块的归一化坐标；送模文字高度低于 16px 时判为读不出。
const recognizer = async ({ tile, view }) => {
  const out = [];
  for (const el of elements) {
    const x = Math.max(el.x, tile.x), y = Math.max(el.y, tile.y);
    const r = Math.min(el.x + el.width, tile.x + tile.width);
    const b = Math.min(el.y + el.height, tile.y + tile.height);
    if (r <= x || b <= y) continue;
    if (projectedTextHeight(el.textHeight ?? 28, view.scale) < 16) continue;
    out.push({
      label: el.label, score: el.score, text: el.text,
      box: { x: (x - tile.x) / tile.width, y: (y - tile.y) / tile.height, width: (r - x) / tile.width, height: (b - y) / tile.height },
    });
  }
  return out;
};

const line = (s) => console.log(s);

line('=== 1. 预处理诊断：整图等比缩放为什么漏掉中段 ===');
const naive = preprocess(image, { maxSide: 1024 });
line(`原图 ${image.width}×${image.height}，高宽比 ${(image.height / image.width).toFixed(2)}`);
line(`整图缩到最长边 1024 → ${naive.width}×${naive.height}，缩放比 ${naive.scale}`);
line(`短边只剩 ${naive.width} px；28px 正文缩放后 ${projectedTextHeight(28, naive.scale).toFixed(2)} px → 糊成一团，中段被模型漏掉`);
const decision = decideTiling(image, { maxSide: 1024 });
line(`切块决策: tile=${decision.tile}（${decision.reason}）`);

line('\n=== 2. 三个关键数字之一：切块尺寸与重叠 ===');
const overlap = overlapForElements(elements, { axis: 'y' });
const plan = planLongImage(image, { elements });
line(`最宽单个元素跨度 = ${overlap} px（跨块表格高 256）→ 重叠 overlap = ${plan.overlap}`);
line(`清晰度折中块尺寸 size = ${plan.size}；步长 step = size - overlap = ${plan.step}`);
line(`精确块数 count = ${plan.count}；经验式 边长/步长 = ${(image.height / plan.step).toFixed(2)}（相对误差 ${(Math.abs(plan.approximateCount - plan.count) / plan.count * 100).toFixed(1)}%，≤20%）`);

line('\n=== 3. 三个关键数字之二：坐标换算（加偏移，再乘缩放比）===');
const mapped = mapChunkBox(
  { x: 0.25, y: 0.5, width: 0.5, height: 0.25 },
  { x: 200, y: 400, width: 512, height: 512 },
  2,
);
line(`块内归一化框 → 原图坐标 = ${JSON.stringify(mapped)}`);
line('公式: ((n.x*chunk.w + chunk.x) * scale, (n.y*chunk.h + chunk.y) * scale, ...)');

line('\n=== 4. 端到端识别 + 合并去重 ===');
const run = () => recognizeLongImage(image, recognizer, { elements });
const r1 = await run();
const r2 = await run();
line(`块内原始检测 ${r1.rawCount} 条 → 合并后 ${r1.detections.length} 个对象`);
for (const d of r1.detections) {
  line(`  [${d.label}] sources=${d.sources} box=${JSON.stringify(d.box)} text=${d.text ?? ''}`);
}
line(`重放两次结果深相等: ${JSON.stringify(r1.detections) === JSON.stringify(r2.detections)}`);

line('\n=== 5. 两种切块路线对照（成本 / 完整度，加权排序）===');
const cmp = compareTilingStrategies({ image, elements });
line(`权重: 完整度 ${cmp.weights.completeness} / 成本 ${cmp.weights.cost}`);
for (const r of cmp.rows) {
  line(`  #${r.rank} ${r.name}: 成本=${r.implementationCost}(约${r.effortDays}人日) 完整度=${r.completeness} 得分=${r.score} 需结构识别=${r.needsStructureRecognition}`);
}
line(`选择: ${cmp.chosen} —— 固定尺寸+重叠（重叠按最宽元素设定），成本低且本场景完整度=1`);
