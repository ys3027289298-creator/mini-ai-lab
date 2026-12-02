
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractClaims, supported, citationGap, confidence, GENERATION_MODES, fabricationRate, readability, rankModes, perSentenceSources, crossSourceMix } from '../src/grounding.mjs';

test('按句切分断言', () => {
  assert.equal(extractClaims('第一句话在这里。第二句也在这里。').length, 2);
});
test('短句被过滤', () => {
  assert.equal(extractClaims('好。').length, 0);
});
test('空输入返回空', () => {
  assert.deepEqual(extractClaims(''), []);
});

test('实体命中算支撑', () => {
  const r = supported('北京是中国的首都', ['北京是中国的首都']);
  assert.equal(r.ok, true);
});
test('完全不沾边不支撑', () => {
  assert.equal(supported('北京是首都', ['上海天气很好']).ok, false);
});
test('返回命中比例', () => {
  const r = supported('北京和上海', ['北京']);
  assert.equal(r.total > 0, true);
});

test('全部有支撑缺口为 0', () => {
  const r = citationGap(['北京是首都'], ['北京是首都']);
  assert.equal(r.ratio, 0);
});
test('无支撑缺口为 1', () => {
  const r = citationGap(['不相关的一句话'], ['完全另一件事']);
  assert.equal(r.ratio, 1);
});
test('列出未支撑项', () => {
  const r = citationGap(['不相关的一句话'], ['别的内容']);
  assert.equal(r.items.length, 1);
});
test('空断言缺口为 0', () => {
  assert.equal(citationGap([], []).ratio, 0);
});

test('置信度计算', () => {
  assert.equal(confidence(['北京是首都'], ['北京是首都']), 1);
});
test('空断言置信度为 0', () => {
  assert.equal(confidence([], []), 0);
});
test('部分支撑', () => {
  const c = confidence(['北京是首都', '不相关的话'], ['北京是首都']);
  assert.ok(c > 0 && c < 1);
});

test('两种生成方式风险与可读性相反', () => {
  assert.equal(GENERATION_MODES.free.risk, 'high');
  assert.equal(GENERATION_MODES.assembly.risk, 'low');
  assert.equal(GENERATION_MODES.assembly.readability, 'low');
});

test('编造率 = 不支持样本 / 总样本', () => {
  assert.equal(fabricationRate([{ supported: true }, { supported: false }]), 0.5);
  assert.equal(fabricationRate([]), 0);
});
test('可读性取均值', () => {
  assert.equal(readability([{ readability: 1 }, { readability: 0 }]), 0.5);
});

test('两方案各算一次编造率与可读性再排序', () => {
  const cands = [
    { mode: 'free', samples: [{ supported: false, readability: 1 }, { supported: false, readability: 1 }] },
    { mode: 'assembly', samples: [{ supported: true, readability: 0.3 }, { supported: true, readability: 0.3 }] },
  ];
  const r = rankModes(cands, { maxFabrication: 0.1 });
  assert.equal(r[0].mode, 'assembly');
  assert.equal(r[0].fabrication, 0);
  assert.equal(r[1].fabrication, 1);
});
test('都达标时选可读性高的', () => {
  const r = rankModes([
    { mode: 'a', samples: [{ supported: true, readability: 0.5 }] },
    { mode: 'b', samples: [{ supported: true, readability: 0.9 }] },
  ]);
  assert.equal(r[0].mode, 'b');
});

test('逐句标注来源', () => {
  const r = perSentenceSources('报销上限五百元。差旅需要审批。', [
    { id: 'p1', text: '报销上限五百元' },
    { id: 'p2', text: '差旅需要审批' },
  ]);
  assert.equal(r[0].sources[0], 'p1');
  assert.equal(r[1].sources[0], 'p2');
});
test('一句话跨两条来源被检出', () => {
  const r = crossSourceMix('报销上限五百元且差旅需要审批。', [
    { id: 'p1', text: '报销上限五百元' },
    { id: 'p2', text: '差旅需要审批' },
  ]);
  assert.equal(r.mixed.length, 1);
  assert.equal(r.ratio, 1);
});
test('单来源不报拼接', () => {
  const r = crossSourceMix('报销上限五百元。', [{ id: 'p1', text: '报销上限五百元' }]);
  assert.equal(r.ratio, 0);
});
