
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crop, groupLines, confidence, needRotate } from '../src/ocr.mjs';

test('正常裁剪', () => {
  assert.deepEqual(crop({ width: 100, height: 100 }, { x: 10, y: 10, width: 50, height: 50 }), { x: 10, y: 10, width: 50, height: 50 });
});
test('裁剪区域超出边界被夹住', () => {
  const r = crop({ width: 100, height: 100 }, { x: 90, y: 90, width: 50, height: 50 });
  assert.equal(r.width, 10);
});
test('负坐标夹到零', () => {
  assert.equal(crop({ width: 100, height: 100 }, { x: -5, y: -5, width: 10, height: 10 }).x, 0);
});
test('同一行的块合并', () => {
  const r = groupLines([{ x: 0, y: 10, text: 'a' }, { x: 20, y: 12, text: 'b' }]);
  assert.equal(r.length, 1);
});
test('合并后按横向排序', () => {
  const r = groupLines([{ x: 20, y: 10, text: 'b' }, { x: 0, y: 10, text: 'a' }]);
  assert.equal(r[0].text, 'ab');
});
test('不同行分开', () => {
  const r = groupLines([{ x: 0, y: 10, text: 'a' }, { x: 0, y: 100, text: 'b' }]);
  assert.equal(r.length, 2);
});
test('行按纵向排序', () => {
  const r = groupLines([{ x: 0, y: 100, text: 'b' }, { x: 0, y: 10, text: 'a' }]);
  assert.equal(r[0].text, 'a');
});
test('置信度取最差的一批', () => {
  // worstRatio 取默认 0.2，三块里只取最差的一块
  const r = confidence([{ score: 0.99 }, { score: 0.99 }, { score: 0.1 }]);
  assert.ok(r.value < 0.5);
});
test('空结果置信度为零', () => {
  assert.equal(confidence([]).reason, 'empty');
});
test('倾斜大要旋转', () => {
  assert.equal(needRotate(5).rotate, true);
});
test('轻微倾斜不旋转', () => {
  assert.equal(needRotate(1).rotate, false);
});
test('负角度也算倾斜', () => {
  assert.equal(needRotate(-5).rotate, true);
});
