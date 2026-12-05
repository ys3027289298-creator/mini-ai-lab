
// 文字识别：区域裁剪、行合并、置信度、方向校正
export function crop(image, region) {
  const x = Math.max(0, Math.min(region.x, image.width));
  const y = Math.max(0, Math.min(region.y, image.height));
  return {
    x, y,
    width: Math.max(0, Math.min(region.width, image.width - x)),
    height: Math.max(0, Math.min(region.height, image.height - y)),
  };
}

// 行合并：识别结果是一个个文字块，要按纵坐标归到同一行
export function groupLines(blocks, { tolerance = 10 } = {}) {
  const lines = [];
  for (const b of [...blocks].sort((a, c) => a.y - c.y || a.x - c.x)) {
    const line = lines.find((l) => Math.abs(l.y - b.y) <= tolerance);
    if (line) { line.blocks.push(b); line.y = (line.y + b.y) / 2; }
    else lines.push({ y: b.y, blocks: [b] });
  }
  return lines.map((l) => ({
    y: l.y,
    text: l.blocks.sort((a, b) => a.x - b.x).map((b) => b.text).join(''),
  })).sort((a, b) => a.y - b.y);
}

// 置信度：整体置信度取最低的几块，平均会被少数准确的高分掩盖
export function confidence(blocks, { worstRatio = 0.2 } = {}) {
  if (!blocks.length) return { value: 0, reason: 'empty' };
  const sorted = [...blocks].sort((a, b) => a.score - b.score);
  const n = Math.max(1, Math.ceil(sorted.length * worstRatio));
  const worst = sorted.slice(0, n);
  return { value: worst.reduce((a, b) => a + b.score, 0) / n, worst: n };
}

// 方向：文字倾斜超过阈值要先旋转再识别，否则整行会糊
export function needRotate(angle, { threshold = 2 } = {}) {
  return { rotate: Math.abs(angle) > threshold, angle };
}
