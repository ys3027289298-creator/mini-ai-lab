
// 图片理解：尺寸预处理、分块、坐标归一、置信度过滤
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
