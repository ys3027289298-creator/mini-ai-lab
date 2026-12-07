
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run, regress, timing, gate } from '../src/benchmark.mjs';

test('全通过', () => {
  assert.equal(run([{ id: 1, input: 1, want: 1 }], (x) => x).rate, 1);
});
test('全失败', () => {
  assert.equal(run([{ id: 1, input: 1, want: 2 }], (x) => x).rate, 0);
});
test('部分通过', () => {
  const r = run([{ id: 1, input: 1, want: 1 }, { id: 2, input: 1, want: 2 }], (x) => x);
  assert.equal(r.pass, 1);
});
test('空用例通过率为零', () => {
  assert.equal(run([], (x) => x).rate, 0);
});
test('回归能检出', () => {
  const prev = { results: [{ id: 1, pass: true }] };
  const now = { results: [{ id: 1, pass: false }] };
  assert.deepEqual(regress(prev, now).broke, [1]);
});
test('一直失败不算回归', () => {
  const prev = { results: [{ id: 1, pass: false }] };
  const now = { results: [{ id: 1, pass: false }] };
  assert.equal(regress(prev, now).count, 0);
});
test('耗时求和', () => {
  assert.equal(timing([10, 20]).total, 30);
});
test('平均耗时', () => {
  assert.equal(timing([10, 20]).avg, 15);
});
test('空样本平均为零', () => {
  assert.equal(timing([]).avg, 0);
});
test('达门槛通过', () => {
  assert.equal(gate({ rate: 1 }).pass, true);
});
test('未达门槛不通过', () => {
  assert.equal(gate({ rate: 0.5 }).pass, false);
});
