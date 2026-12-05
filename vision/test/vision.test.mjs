
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preprocess, tile, denormalize, filter } from '../src/vision.mjs';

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
