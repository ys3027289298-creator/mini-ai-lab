
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  falseWakeRate, rateCeiling, rateOk, nextUpload,
  uploadWindow, clipToWindow, validConsent, availableFeatures,
  deletable, deleteByUser, updatePackage, shouldRollback, pickArchitecture,
} from '../src/wakeup.mjs';

test('误唤醒率是误唤醒除以总唤醒', () => {
  assert.equal(falseWakeRate(3, 100), 0.03);
});
test('没有唤醒时率按 0 算', () => {
  assert.equal(falseWakeRate(0, 0), 0);
});
test('越敏感上限越低', () => {
  assert.ok(rateCeiling('high') < rateCeiling('low'));
});
test('率超上限不达标', () => {
  assert.equal(rateOk(3, 100, 'high'), false);
  assert.equal(rateOk(3, 100, 'low'), true);
});
test('本地不过什么都不传', () => {
  assert.equal(nextUpload({ localPass: false }), 'none');
});
test('云端确认前只传特征', () => {
  assert.equal(nextUpload({ localPass: true, cloudConfirmed: false }), 'features');
});
test('确认通过才传窗口内音频', () => {
  assert.equal(nextUpload({ localPass: true, cloudConfirmed: true }), 'windowed-audio');
});
test('窗口长度由唤醒词时长定', () => {
  const w = uploadWindow(10000, 800, { preMs: 500, postMs: 500 });
  assert.deepEqual(w, { start: 9500, end: 11300 });
});
test('窗口外的段被裁掉', () => {
  const w = uploadWindow(10000, 800, { preMs: 500, postMs: 500 });
  const segs = [
    { start: 1000, end: 2000 },
    { start: 9600, end: 10000 },
    { start: 12000, end: 13000 },
  ];
  assert.equal(clipToWindow(segs, w).length, 1);
});
test('藏在隐私政策里的授权不算数', () => {
  assert.equal(validConsent({ explicit: true, separateFromPolicy: false, retentionDays: 30, purpose: 'x' }), false);
});
test('授权要写清存多久和用途', () => {
  assert.equal(validConsent({ explicit: true, separateFromPolicy: true, retentionDays: 30, purpose: '模型迭代' }), true);
  assert.equal(validConsent({ explicit: true, separateFromPolicy: true, purpose: '模型迭代' }), false);
});
test('拒绝授权仍能用基础功能', () => {
  assert.deepEqual(availableFeatures(null), ['wake', 'asr']);
  assert.ok(availableFeatures({ explicit: true, separateFromPolicy: true, retentionDays: 30, purpose: 'x' }).includes('model-improvement'));
});
test('元数据没带用户标识的删不掉', () => {
  const files = [{ meta: { userId: 'u1' } }, { meta: {} }];
  assert.equal(deletable(files, 'u1').length, 1);
});
test('删除返回删掉的文件数', () => {
  const files = [{ meta: { userId: 'u1' } }, { meta: { userId: 'u1' } }, { meta: { userId: 'u2' } }];
  const r = deleteByUser(files, 'u1');
  assert.equal(r.deleted, 2);
  assert.equal(r.remaining.length, 1);
});
test('更新包体积由模型大小定', () => {
  assert.equal(updatePackage(1000000).sizeBytes, 1000000 + 4096);
});
test('误唤醒率上升触发回滚', () => {
  assert.equal(shouldRollback(0.01, 0.03), true);
  assert.equal(shouldRollback(0.03, 0.01), false);
});
test('准确率达标者里挑暴露最小的', () => {
  const pick = pickArchitecture([
    { name: 'local-full', accuracy: 0.93, exposure: 0 },
    { name: 'cloud-assisted', accuracy: 0.97, exposure: 100 },
  ], { minAccuracy: 0.9 });
  assert.equal(pick.name, 'local-full');
});
test('本地准确率不达标时选云端辅助', () => {
  const pick = pickArchitecture([
    { name: 'local-full', accuracy: 0.8, exposure: 0 },
    { name: 'cloud-assisted', accuracy: 0.97, exposure: 100 },
  ], { minAccuracy: 0.9 });
  assert.equal(pick.name, 'cloud-assisted');
});
