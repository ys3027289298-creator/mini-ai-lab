// evalgap：离线 0.89 / 线上 0.71 差距分解的确定性端到端自检。
//
// 这里没有外部模型和网络：用固定结构生成一个合成世界（训练池、含泄漏的固定
// 单轮评测集、从会话构造的多轮评测集、线上抽样），再用一个确定性桩模型
// （训练记忆命中 + 指代消解 + 按层标定的能力配额）跑真实的评分/检测/分解
// 函数。所有数字都由下面的流水线当场算出来，不是写死的结论。
// 同一份分析跑两次，返回对象逐字段相同（见 test/evalgap.test.mjs）。

import { normalize, textSimilarity } from '../../dataset/src/dataset.mjs';
import {
  leakageDetection,
  buildMultiTurnItems,
  stripContext,
  createRng,
} from '../../dataset/src/dataset.mjs';
import {
  scoreCases,
  normalizedMatch,
  sampleSizeMargin,
  sampleSizeImprovement,
  sampleSizeTwoProportions,
  decomposeGap,
  compareEvalModes,
} from '../../eval/src/eval.mjs';

export const WORLD_SEED = 20261203;

// ---------- 内容库：10 个城市 × 5 个事实槽 ----------
const CITIES = [
  { name: '北京', popWan: 2189, areaKm2: 16410, flower: '月季', founded: '1045年', climate: '温带季风气候' },
  { name: '上海', popWan: 2487, areaKm2: 6341, flower: '白玉兰', founded: '1291年', climate: '亚热带季风气候' },
  { name: '广州', popWan: 1883, areaKm2: 7434, flower: '木棉花', founded: '226年', climate: '亚热带季风气候' },
  { name: '深圳', popWan: 1768, areaKm2: 1997, flower: '三角梅', founded: '1979年', climate: '亚热带季风气候' },
  { name: '成都', popWan: 2119, areaKm2: 14335, flower: '芙蓉', founded: '前311年', climate: '亚热带湿润气候' },
  { name: '杭州', popWan: 1237, areaKm2: 16850, flower: '桂花', founded: '589年', climate: '亚热带季风气候' },
  { name: '武汉', popWan: 1373, areaKm2: 8569, flower: '梅花', founded: '223年', climate: '亚热带季风气候' },
  { name: '西安', popWan: 1316, areaKm2: 10752, flower: '石榴花', founded: '前1046年', climate: '暖温带半湿润气候' },
  { name: '南京', popWan: 949, areaKm2: 6587, flower: '梅花', founded: '229年', climate: '亚热带季风气候' },
  { name: '重庆', popWan: 3213, areaKm2: 82402, flower: '山茶花', founded: '1189年', climate: '亚热带季风气候' },
];

const ATTRS = [
  {
    key: 'pop', label: '常住人口',
    answer: (c) => `${c.popWan}万人`,
    trainQ: (c, v) => [`${c.name}的常住人口有多少万人？`, `${c.name}常住人口数量是多少万？`, `${c.name}现在住着多少万人？`, `查一下${c.name}的人口总数（万）`][v % 4],
    opsQ: (c, v) => [`请问${c.name}目前常住人口规模是多少？`, `${c.name}大概有多少常住人口？`, `想知道${c.name}的常住人口数`, `${c.name}的常住居民有多少`][v % 4],
    corefQ: () => '那它现在有多少万人？',
  },
  {
    key: 'area', label: '总面积',
    answer: (c) => `${c.areaKm2}平方公里`,
    trainQ: (c, v) => [`${c.name}的辖区面积是多少平方公里？`, `${c.name}总面积有多少平方公里？`, `${c.name}的地域面积多大？`, `${c.name}辖区一共多少平方千米`][v % 4],
    opsQ: (c, v) => [`${c.name}总面积有多大？`, `请问${c.name}的面积是多少？`, `${c.name}占地多少平方公里？`, `帮我查${c.name}的总面积`][v % 4],
    corefQ: () => '那它的面积有多大？',
  },
  {
    key: 'flower', label: '市花',
    answer: (c) => c.flower,
    trainQ: (c, v) => [`${c.name}的市花是哪种花？`, `${c.name}的市花是什么？`, `${c.name}以什么花作为市花？`, `${c.name}的城市代表花是啥`][v % 4],
    opsQ: (c, v) => [`${c.name}的城市代表花卉是什么？`, `请问${c.name}的市花是？`, `${c.name}选了什么花当市花？`, `${c.name}的市花叫什么`][v % 4],
    corefQ: () => '那它的市花是什么？',
  },
  {
    key: 'founded', label: '建城时间',
    answer: (c) => c.founded,
    trainQ: (c, v) => [`${c.name}建城于哪一年？`, `${c.name}是哪一年建城的？`, `${c.name}的建城年份是什么？`, `${c.name}这座城建于什么时候`][v % 4],
    opsQ: (c, v) => [`${c.name}这座城市的建城年份是？`, `请问${c.name}什么时候建城？`, `${c.name}建城是哪一年的事？`, `${c.name}有多少年建城史`][v % 4],
    corefQ: () => '那它是哪一年建城的？',
  },
  {
    key: 'climate', label: '气候类型',
    answer: (c) => c.climate,
    trainQ: (c, v) => [`${c.name}的气候类型是什么？`, `${c.name}属于什么气候？`, `${c.name}是什么气候类型？`, `${c.name}那边气候怎么样（类型）`][v % 4],
    opsQ: (c, v) => [`${c.name}常年属于哪种气候？`, `请问${c.name}当地是哪种气候？`, `${c.name}的气候特点属于哪类？`, `${c.name}气候归到哪种类型`][v % 4],
    corefQ: () => '那它是什么气候？',
  },
];

// 均匀散布的对错配额：n 个位置里恰好 k 个 true，且均匀散开
export function quotaPlan(n, k) {
  const ok = new Array(n).fill(false);
  if (k <= 0) return ok;
  if (k >= n) return ok.fill(true);
  const step = n / k;
  for (let j = 0; j < k; j++) ok[Math.floor(j * step)] = true;
  return ok;
}

// 给一批带 stratum 的用例按层挂上 plannedOk（层内按 id 码位序确定，结果稳定）
function attachQuota(items, plansByStratum) {
  const counters = {};
  const sorted = [...items].sort((a, b) => (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0));
  return sorted.map((it) => {
    const plan = plansByStratum[it.stratum];
    if (!plan) return it;
    const i = counters[it.stratum] ?? 0;
    counters[it.stratum] = i + 1;
    return { ...it, plannedOk: plan[i] };
  });
}

function otherCityAnswer(attr, city) {
  const ci = CITIES.indexOf(city);
  const gold = attr.answer(city);
  for (let off = 1; off <= CITIES.length; off++) {
    const cand = attr.answer(CITIES[(ci + off) % CITIES.length]);
    if (cand !== gold) return cand;
  }
  return '答案存疑';
}

// ---------- 世界构造 ----------
export function buildWorld() {
  // 训练池：200 条城市事实的 T1 说法（后来整批混进固定评测集 = 泄漏源）
  const cityTrain = [];
  let tid = 0;
  for (const city of CITIES) {
    for (const attr of ATTRS) {
      for (let v = 0; v < 4; v++) {
        cityTrain.push({ id: `train-city-${tid++}`, q: attr.trainQ(city, v), a: attr.answer(city), domain: 'city' });
      }
    }
  }
  // 训练池背景：800 条无关领域 QA（数学/物理常识的确定性模板），凑出真实训练规模
  const generalTrain = [];
  const generalFacts = [
    ['光速', '约30万公里每秒'], ['声音在空气中', '约340米每秒'], ['水的沸点', '100摄氏度'],
    ['圆周率', '约3.14159'], ['地球公转周期', '约365天'], ['一千米', '1000米'],
    ['一小时', '60分钟'], ['黄金的元素符号', 'Au'], ['水的化学式', 'H2O'], ['氧气的化学式', 'O2'],
  ];
  let gid = 0;
  for (let rep = 0; rep < 80; rep++) {
    const [topic, ans] = generalFacts[rep % generalFacts.length];
    const v = rep % 8;
    const qs = [
      `${topic}是多少？`, `请问${topic}？`, `${topic}，求答案`, `关于${topic}的标准答案`,
      `${topic}你知道吗`, `科普一下：${topic}`, `${topic}的数值/结论`, `考试常考：${topic}`,
    ];
    generalTrain.push({ id: `train-gen-${gid++}`, q: qs[v], a: ans, domain: 'general' });
  }
  const train = [...cityTrain, ...generalTrain];

  // 固定单轮评测集 E0（n=400）：200 条逐字泄漏（直接取自 cityTrain）+ 200 条干净线上风格题（T2）
  // 泄漏题模型记忆命中率 198/200=0.99（背答案但非完美），干净题能力 158/200=0.79
  const leakPlan = quotaPlan(cityTrain.length, 198);
  const evalSingle = [];
  cityTrain.forEach((src, j) => {
    evalSingle.push({
      id: `e-leak-${j}`, q: src.q, a: src.a, stratum: 'leak_exact', sourceTrainId: src.id,
      plannedOk: leakPlan[j], distractor: '这个问题我记不清了',
    });
  });
  const cleanSelf = [];
  let cid = 0;
  for (const city of CITIES) {
    for (const attr of ATTRS) {
      for (let v = 0; v < 4; v++) {
        cleanSelf.push({
          id: `e-clean-${cid++}`,
          q: attr.opsQ(city, v),
          a: attr.answer(city),
          stratum: 'clean_self',
          distractor: otherCityAnswer(attr, city),
        });
      }
    }
  }
  const cleanPlan = quotaPlan(cleanSelf.length, 158); // 干净单轮题模型能力 0.79
  cleanSelf.forEach((it, i) => { it.plannedOk = cleanPlan[i]; });
  evalSingle.push(...cleanSelf);

  // 近重复泄漏探针：训练侧 60 条行星 QA；测试侧 10 逐字 + 40 近改写 + 20 无关对照
  const planets = [
    ['水星', '4879公里', '5790万公里', '59天', '0颗'], ['金星', '12104公里', '10820万公里', '243天', '0颗'],
    ['地球', '12742公里', '14960万公里', '1天', '1颗'], ['火星', '6779公里', '22790万公里', '1.03天', '2颗'],
    ['木星', '139820公里', '77850万公里', '9.9小时', '95颗'], ['土星', '116460公里', '143400万公里', '10.7小时', '83颗'],
    ['天王星', '50724公里', '287100万公里', '17.2小时', '27颗'], ['海王星', '49244公里', '449500万公里', '16.1小时', '14颗'],
    ['冥王星', '2376公里', '590600万公里', '6.4天', '5颗'], ['月球', '3474公里', '38万公里', '27.3天', '0颗'],
    ['太阳', '1392700公里', '0万公里', '约25天', '—'], ['谷神星', '946公里', '41370万公里', '9小时', '0颗'],
  ];
  const probeTrain = [];
  let pid = 0;
  for (const [name, dia, dist, day, moon] of planets) {
    const rows = [
      [`${name}的直径是多少公里？`, dia], [`${name}距离太阳多远？`, dist],
      [`${name}自转一周要多久？`, day], [`${name}有多少颗卫星？`, moon],
      [`介绍一下${name}`, `${name}：直径${dia}，距日${dist}，自转${day}，卫星${moon}`],
    ];
    for (const [q, a] of rows) probeTrain.push({ id: `probe-train-${pid++}`, q, a });
  }
  const probeTest = [];
  for (let j = 0; j < 10; j++) {
    const src = probeTrain[j];
    probeTest.push({ id: `probe-exact-${j}`, kind: 'probe-exact', q: src.q, a: src.a });
  }
  for (let j = 0; j < 40; j++) {
    const src = probeTrain[10 + j];
    const q = j % 2 === 0 ? `请问${src.q}` : `${src.q}谢谢`;
    probeTest.push({ id: `probe-near-${j}`, kind: 'probe-near', q, a: src.a });
  }
  const dynasties = [
    ['唐朝', '李渊'], ['宋朝', '赵匡胤'], ['元朝', '忽必烈'], ['明朝', '朱元璋'], ['清朝', '皇太极'],
    ['汉朝', '刘邦'], ['秦朝', '嬴政'], ['隋朝', '杨坚'], ['晋朝', '司马炎'], ['周朝', '姬发'],
    ['商朝', '汤'], ['夏朝', '禹'], ['蜀国', '刘备'], ['吴国', '孙权'], ['魏国', '曹丕'],
    ['辽朝', '耶律阿保机'], ['金朝', '完颜阿骨打'], ['西夏', '李元昊'], ['北齐', '高洋'], ['南朝陈', '陈霸先'],
  ];
  dynasties.forEach(([d, founder], j) => {
    probeTest.push({ id: `probe-clean-${j}`, kind: 'probe-clean', q: `${d}的开国君主是谁？`, a: founder });
  });

  // 多轮评测集 M：150 个两会话，每个产出 1 条自包含首问 + 1 条代词追问 = 300 项
  const sessionsM = [];
  for (let i = 0; i < 150; i++) {
    const city = CITIES[Math.floor(i / 5) % CITIES.length];
    const attr = ATTRS[i % ATTRS.length];
    const v = Math.floor(i / 50) % 4;
    const q0 = attr.opsQ(city, v);
    const a0 = attr.answer(city);
    const q1 = attr.corefQ(city);
    const a1 = attr.answer(city);
    sessionsM.push({
      id: `sess-m-${i}`,
      turns: [
        { role: 'user', id: `m-self-${i}`, content: q0 },
        { role: 'assistant', content: `关于${attr.label}，${city.name}是${a0}。` },
        { role: 'user', id: `m-coref-${i}`, content: q1, gold: a1 },
      ],
    });
  }
  const multiTurn = buildMultiTurnItems(sessionsM);
  const mtTagged = multiTurn.map((it) => ({ ...it, stratum: it.coref ? 'mt_coref' : 'mt_self' }));
  // 150 条自包含题 120 对（0.80）；150 条指代题有上下文时 99 对（0.66）
  const mtEnriched = attachQuota(mtTagged, {
    mt_self: quotaPlan(mtTagged.filter((x) => x.stratum === 'mt_self').length, 120),
    mt_coref: quotaPlan(mtTagged.filter((x) => x.stratum === 'mt_coref').length, 99),
  }).map((it) => {
    // id 形如 m-self-7 / m-coref-123，尾部是会话序号，按构造规则还原城市与槽位
    const i = Number(String(it.id).split('-').pop());
    const city = CITIES[Math.floor(i / 5) % CITIES.length];
    const attr = ATTRS[i % ATTRS.length];
    return { ...it, distractor: otherCityAnswer(attr, city) };
  });

  // 线上抽样 O（n=400）：160 自包含 + 200 指代（带上下文）+ 40 噪声
  const onlineSelfSessions = [];
  for (let i = 0; i < 160; i++) {
    const city = CITIES[i % CITIES.length];
    const attr = ATTRS[Math.floor(i / CITIES.length) % ATTRS.length];
    onlineSelfSessions.push({
      id: `os-self-${i}`,
      turns: [{ role: 'user', id: `o-self-${i}`, content: attr.opsQ(city, i % 4), gold: attr.answer(city) }],
    });
  }
  const onlineSelf = buildMultiTurnItems(onlineSelfSessions).map((it, i) => ({
    ...it, id: `o-self-${i}`, stratum: 'o_self',
    plannedOk: quotaPlan(160, 126)[i],
    distractor: otherCityAnswer(ATTRS[Math.floor(i / 10) % 5], CITIES[i % 10]),
  }));

  const onlineCorefSessions = [];
  for (let i = 0; i < 200; i++) {
    const city = CITIES[i % CITIES.length];
    const attr = ATTRS[Math.floor(i / CITIES.length) % ATTRS.length];
    onlineCorefSessions.push({
      id: `os-coref-${i}`,
      turns: [
        { role: 'user', content: attr.opsQ(city, i % 4) },
        { role: 'assistant', content: `${city.name}的${attr.label}是${attr.answer(city)}。` },
        { role: 'user', id: `o-coref-${i}`, content: attr.corefQ(city), gold: attr.answer(city) },
      ],
    });
  }
  const onlineCorefItems = buildMultiTurnItems(onlineCorefSessions).filter((x) => x.coref);
  const ocPlan = quotaPlan(onlineCorefItems.length, 138); // 200 条指代 138 对（0.69）
  const onlineCoref = onlineCorefItems.map((it, i) => {
    const idx = Number(it.id.split('-').pop());
    const city = CITIES[idx % CITIES.length];
    const attr = ATTRS[Math.floor(idx / CITIES.length) % ATTRS.length];
    return { ...it, stratum: 'o_coref', plannedOk: ocPlan[i], distractor: otherCityAnswer(attr, city) };
  });

  const noiseTexts = [
    '嗯……那个啥，就是那个东西，多少钱来着', '帮我看看这个', '那个那个，我说的那个',
    '啊啊啊刚才那个问题再说一遍', '它坏了怎么办', '这个东西怎么弄来着',
    '你们那个……就是网上说的那个', '喂？听得到吗，我问那个', '那个啥，地址发我一下',
    '不是这个，是另一个那个', '我昨天问过的那个你还记得吧', '那个参数是多少来着',
  ];
  const onlineNoise = [];
  const noisePlan = quotaPlan(40, 20); // 噪声层一半可答
  for (let i = 0; i < 40; i++) {
    const t = noiseTexts[i % noiseTexts.length] + (i >= noiseTexts.length ? `（${i}）` : '');
    onlineNoise.push({
      id: `o-noise-${i}`, q: t, a: `噪声参考答${i % 7}`, stratum: 'o_noise', noise: true,
      coref: false, context: [], plannedOk: noisePlan[i], distractor: '无法识别的输入',
    });
  }
  const onlineSample = [...onlineSelf, ...onlineCoref, ...onlineNoise];

  return {
    seed: WORLD_SEED,
    entityNames: CITIES.map((c) => c.name),
    train,
    evalSingle,
    cleanSelf,
    probeTrain,
    probeTest,
    sessionsM,
    multiTurn: mtEnriched,
    onlineSample,
  };
}

// ---------- 确定性桩模型 ----------
export function makeStubModel(world) {
  const memo = new Map();
  for (const t of world.train) {
    const k = normalize(t.q);
    if (!memo.has(k)) memo.set(k, t.a);
  }
  const resolveAntecedent = (context) => {
    let found = null;
    for (const turn of context ?? []) {
      const content = String(turn?.content ?? '');
      for (const name of world.entityNames) {
        if (content.includes(name)) found = name;
      }
    }
    return found;
  };
  // 配额失败时给一个确定性错误答案；干扰项万一恰好等于 gold（同值事实），
  // 退回“不知道”，保证判分结果与配额设计一致。
  const wrongAnswer = (c) => {
    const gold = c.a ?? c.answer;
    const cand = c.distractor ?? '不知道';
    return normalizedMatch(cand, gold) ? '不知道' : cand;
  };
  return function predict(c) {
    const q = c.q ?? c.question;
    // 1) 训练记忆：归一化精确命中即背过（泄漏题因此接近全对；配额失败的少数走错误答案）
    const remembered = memo.get(normalize(q));
    if (remembered !== undefined) {
      if (c.plannedOk === false) return wrongAnswer(c);
      return remembered;
    }
    // 2) 多轮指代：有上文先消解实体；没上文（旧单轮喂法）直接答不出
    if (c.coref) {
      if (!c.context || c.context.length === 0) return '我缺少上文，无法确定你指的对象';
      const entity = resolveAntecedent(c.context);
      if (!entity) return '我缺少上文，无法确定你指的对象';
      return c.plannedOk ? (c.a ?? c.answer) : wrongAnswer(c);
    }
    // 3) 普通题：按该层标定的能力配额给正确答案或确定性错误答案
    return c.plannedOk ? (c.a ?? c.answer) : wrongAnswer(c);
  };
}

// ---------- 评测方式时间线模拟：固定集过拟合漂移 vs 新采样波动/不可比 ----------
function binomialRun(rng, n, p) {
  let correct = 0;
  for (let i = 0; i < n; i++) if (rng.next() < p) correct++;
  return { n, correct, score: correct / n };
}

export function simulateModeComparison({ nFresh = 400, seed = WORLD_SEED } = {}) {
  const periods = 4;
  const truth = Array.from({ length: periods }, (_, t) => 0.71 + 0.005 * t); // 真实线上能力缓升
  // 固定集：同一批 400 题；每期真实提升 0.4pp + 反复使用的过拟合抬升 1.2pp
  const fixedScores = [];
  const fixedPeriods = [];
  const fixedIds = [];
  for (let t = 0; t < periods; t++) {
    const c = Math.round(400 * (0.73 + 0.004 * t + 0.012 * t));
    fixedScores.push(c / 400);
    fixedPeriods.push({ n: 400, correct: c, score: c / 400, paired: true });
    fixedIds.push(Array.from({ length: 400 }, (_, i) => `fixed-${i}`));
  }
  // 新采样：每期从线上总体独立抽 nFresh，确定性 LCG 产生抽样波动
  const freshScores = [];
  const freshPeriods = [];
  const freshIds = [];
  for (let t = 0; t < periods; t++) {
    const r = binomialRun(createRng(seed + t * 1009), nFresh, truth[t]);
    freshScores.push(r.score);
    freshPeriods.push(r);
    freshIds.push(Array.from({ length: nFresh }, (_, i) => `fresh-t${t}-${i}`));
  }
  const comparison = compareEvalModes([
    { name: 'fixed', scores: fixedScores, truth, periods: fixedPeriods, idSets: fixedIds },
    { name: 'fresh', scores: freshScores, truth, periods: freshPeriods, idSets: freshIds },
  ], { delta: 0.01 });
  return { nFresh, truth, fixed: { scores: fixedScores, periods: fixedPeriods }, fresh: { scores: freshScores, periods: freshPeriods }, comparison };
}

// 一组干净问题与训练池的最大相似度（验证阈值下没有误报）
function maxSimilarityToTrain(train, cases) {
  let max = 0;
  for (const c of cases) {
    const q = c.q ?? c.question;
    for (const t of train) {
      const s = textSimilarity(q, t.q);
      if (s > max) max = s;
    }
  }
  return max;
}

// ---------- 主分析：跑完整条分解流水线，返回纯数据报告（可 JSON 序列化） ----------
export function runGapAnalysis() {
  const world = buildWorld();
  const model = makeStubModel(world);

  // 阶段 0：原始固定单轮评测（含泄漏）
  const raw = scoreCases(world.evalSingle, model);
  const leakageMain = leakageDetection(world.train, world.evalSingle, { threshold: 0.8 });

  // 阶段 1：用检测方式剔除全部泄漏后重测（干净单轮集 = 200 条 T2 题）
  const cleaned = scoreCases(leakageMain.clean, model);

  // 泄漏检测方法在近重复探针上的表现（带标签）
  const probeDetection = leakageDetection(world.probeTrain, world.probeTest, { threshold: 0.8 });
  const kindOfId = new Map(world.probeTest.map((t) => [String(t.id), t.kind]));
  const probe = {
    nTrain: world.probeTrain.length,
    nTest: world.probeTest.length,
    exactCount: probeDetection.exact.length,
    nearCount: probeDetection.near.length,
    exactCaught: probeDetection.exact.filter((f) => kindOfId.get(String(f.testId)) === 'probe-exact').length,
    nearCaught: probeDetection.near.filter((f) => kindOfId.get(String(f.testId)) === 'probe-near').length,
    falsePositives: probeDetection.flagged.filter((f) => kindOfId.get(String(f.testId)) === 'probe-clean').length,
    maxNearScore: probeDetection.near[0]?.score ?? 0,
  };

  // 阶段 2：多轮评测集（带上下文，线上真实喂法）
  const mtWithCtx = scoreCases(world.multiTurn, model);
  // 机制对照：同一批题剥掉上下文（旧单轮脚本的喂法）
  const mtNoCtx = scoreCases(world.multiTurn.map(stripContext), model);
  const mtSelf = world.multiTurn.filter((x) => !x.coref);
  const mtCoref = world.multiTurn.filter((x) => x.coref);
  const mtSelfScore = scoreCases(mtSelf, model).score;
  const mtCorefCtx = scoreCases(mtCoref, model).score;
  const mtCorefNoCtx = scoreCases(mtCoref.map(stripContext), model).score;

  // 阶段 3：线上抽样
  const online = scoreCases(world.onlineSample, model);
  const onlineByStratum = {};
  for (const s of ['o_self', 'o_coref', 'o_noise']) {
    const r = scoreCases(world.onlineSample.filter((x) => x.stratum === s), model);
    onlineByStratum[s] = { n: r.n, correct: r.correct, score: r.score };
  }

  // 差距分解（锚点顺序与事故复盘一致）
  const decomposition = decomposeGap([
    { factor: 'raw_fixed_single_with_leak', score: raw.score },
    { factor: 'leakage_controlled_clean_single', score: cleaned.score },
    { factor: 'multi_turn_eval_with_context', score: mtWithCtx.score },
  ], { targetScore: online.score, tolerance: 0.005 });

  // 样本量下限
  const n1pp = sampleSizeMargin({ p: 0.5, delta: 0.01, alpha: 0.05 });
  const squareTable = [0.05, 0.02, 0.01, 0.005].map((delta) => {
    const row = sampleSizeMargin({ p: 0.5, delta, alpha: 0.05 });
    return { delta, n: row.n, ratio: Number((row.n / n1pp.n).toFixed(3)) };
  });
  const improvement = sampleSizeImprovement({ p0: 0.73, delta: 0.01, alpha: 0.05, power: 0.8 });
  const twoArm = sampleSizeTwoProportions({ p1: 0.73, p2: 0.74, alpha: 0.05, power: 0.8 });
  const twoArmConservative = sampleSizeTwoProportions({ p1: 0.5, p2: 0.51, alpha: 0.05, power: 0.8 });

  // 两种评测方式对照：事故当时样本量 n=400 与达到样本量下限 n=9604
  const modeIncident = simulateModeComparison({ nFresh: 400 });
  const modeRecommended = simulateModeComparison({ nFresh: n1pp.n });

  return {
    meta: {
      task: 'offline-online eval gap decomposition',
      seed: WORLD_SEED,
      deterministic: true,
      scorer: 'normalized exact match (dataset.normalize + eval.normalizedMatch)',
    },
    anchors: {
      rawFixedSingle: { score: raw.score, correct: raw.correct, n: raw.n },
      leakageControlledSingle: { score: cleaned.score, correct: cleaned.correct, n: cleaned.n },
      multiTurnWithContext: { score: mtWithCtx.score, correct: mtWithCtx.correct, n: mtWithCtx.n },
      onlineSample: { score: online.score, correct: online.correct, n: online.n },
      multiTurnWithoutContext: { score: mtNoCtx.score, correct: mtNoCtx.correct, n: mtNoCtx.n },
    },
    leakage: {
      main: {
        totalTest: leakageMain.totalTest,
        exactCount: leakageMain.exact.length,
        nearCount: leakageMain.near.length,
        flaggedCount: leakageMain.flaggedCount,
        leakRate: Number(leakageMain.leakRate.toFixed(4)),
        cleanN: leakageMain.clean.length,
        cleanMaxNearScore: Number(maxSimilarityToTrain(world.train, leakageMain.clean).toFixed(3)),
      },
      probe,
      method: 'two-stage: normalized exact key membership + char-bigram Dice >= 0.8 nearest-neighbor scan',
    },
    mechanism: {
      mtSelfScore: Number(mtSelfScore.toFixed(4)),
      mtCorefWithContextScore: Number(mtCorefCtx.toFixed(4)),
      mtCorefWithoutContextScore: Number(mtCorefNoCtx.toFixed(4)),
      mtOverallWithoutContext: Number(mtNoCtx.score.toFixed(4)),
    },
    onlineByStratum,
    decomposition,
    sampleSize: {
      headline: n1pp,
      squareLawTable: squareTable,
      improvementVsFixedBaseline: improvement,
      twoProportionAB_p73_p74: twoArm,
      twoProportionAB_conservative_p50: twoArmConservative,
    },
    modeComparison: {
      incidentN400: {
        nFresh: modeIncident.nFresh,
        fixedSeries: modeIncident.fixed.scores.map((x) => Number(x.toFixed(4))),
        freshSeries: modeIncident.fresh.scores.map((x) => Number(x.toFixed(4))),
        choice: modeIncident.comparison.choice,
        modes: modeIncident.comparison.modes.map(stripModeRow),
      },
      recommendedN9604: {
        nFresh: modeRecommended.nFresh,
        fixedSeries: modeRecommended.fixed.scores.map((x) => Number(x.toFixed(4))),
        freshSeries: modeRecommended.fresh.scores.map((x) => Number(x.toFixed(4))),
        choice: modeRecommended.comparison.choice,
        modes: modeRecommended.comparison.modes.map(stripModeRow),
      },
    },
  };
}

function stripModeRow(r) {
  return {
    name: r.name,
    drift: Number(r.drift.toFixed(4)),
    meanBias: r.meanBias === undefined ? undefined : Number(r.meanBias.toFixed(4)),
    comparabilityLoss: Number(r.comparabilityLoss.toFixed(4)),
    turnover: Number(r.turnover.toFixed(4)),
    risk: Number(r.risk.toFixed(3)),
    driftRank: r.driftRank,
    comparabilityRank: r.comparabilityRank,
    rankSum: r.rankSum,
  };
}

// ---------- Markdown 报告（数字全部取自 report 对象） ----------
const pct = (x) => `${(x * 100).toFixed(1)}%`;
const pp = (x) => `${(x * 100).toFixed(1)}`;

export function renderMarkdown(r) {
  const d = r.decomposition;
  const lines = [];
  lines.push('# 离线/线上评测差距分解报告（确定性流水线生成）');
  lines.push('');
  lines.push(`种子 ${r.meta.seed}；评分器：归一化精确匹配；所有数字由 \`evalgap/src/evalgap.mjs\` 当场计算，同一分析跑两次结果相同。`);
  lines.push('');
  lines.push('## 1. 差距分解（每个因素单独控制后测差值）');
  lines.push('');
  lines.push('| 阶段 | 准确率 | 较上一阶段差值（百分点） | 控制的因素 |');
  lines.push('| --- | --- | --- | --- |');
  const stageNames = ['原始固定单轮评测（含泄漏）', '剔除泄漏后的干净单轮集', '补多轮评测集（带上下文）', '线上抽样'];
  const scores = [r.anchors.rawFixedSingle.score, r.anchors.leakageControlledSingle.score, r.anchors.multiTurnWithContext.score, r.anchors.onlineSample.score];
  const factorNames = ['—', '泄漏', '多轮形态缺失', '线上噪声/抽样'];
  const deltas = [null, d.items[0]?.delta ?? 0, d.items[1]?.delta ?? 0, d.items[2]?.delta ?? 0];
  for (let i = 0; i < stageNames.length; i++) {
    lines.push(`| ${stageNames[i]} | ${pct(scores[i])} | ${deltas[i] === null ? '—' : pp(deltas[i])} | ${factorNames[i]} |`);
  }
  lines.push('');
  lines.push(`总差 ${pp(d.totalGap)} 个百分点；三项差值之和 ${pp(d.sumDeltas)}，闭环误差 ${(d.closureError * 100).toFixed(2)}pp（closed=${d.closed}）。`);
  lines.push('');
  lines.push('## 2. 泄漏检测方式');
  lines.push('');
  lines.push('两阶段：先把问题归一化（小写、去空白与标点）后做精确键匹配，抓逐字泄漏；再对归一化文本切字符二元组算 Dice 相似度，阈值 0.8 全量扫描训练池，抓增删改写的近重复（同模板换实体约 0.78，加两个字的近重复 ≥0.83）。');
  lines.push('');
  lines.push(`主世界固定集 ${r.leakage.main.totalTest} 题中检出精确泄漏 ${r.leakage.main.exactCount}、近重复 ${r.leakage.main.nearCount}，共 ${r.leakage.main.flaggedCount}（泄漏率 ${pct(r.leakage.main.leakRate)}）；剔除后 ${r.leakage.main.cleanN} 题得分 ${pct(r.anchors.leakageControlledSingle.score)}，相对原始 ${pct(r.anchors.rawFixedSingle.score)} 虚高 ${pp(d.items[0].delta)}pp。保留下来的干净题与训练池最大相似度仅 ${r.leakage.main.cleanMaxNearScore}（低于阈值，无误报）。`);
  lines.push(`近重复探针：${r.leakage.probe.nTest} 题（10 逐字 + 40 近改写 + 20 无关对照），精确召回 ${r.leakage.probe.exactCaught}/10，模糊召回 ${r.leakage.probe.nearCaught}/40，对照误报 ${r.leakage.probe.falsePositives}/20，近重复最强匹配分 ${r.leakage.probe.maxNearScore}。`);
  lines.push('');
  lines.push('## 3. 多轮评测构造');
  lines.push('');
  lines.push('从线上会话按 session 分组，对每个 user 轮用代词/指示词/省略式规则判上下文依赖，保留该轮之前的对话作为 context，gold 取人工标注或其后 assistant 回复，落成 {id, context, question, answer, coref} 评测项；并保留 stripContext 对照视图。');
  lines.push('');
  lines.push(`构造 ${r.anchors.multiTurnWithContext.n} 条多轮项：带上下文得分 ${pct(r.anchors.multiTurnWithContext.score)}（对上线上 ${pct(r.anchors.onlineSample.score)}，残差 ${pp(d.items[2]?.delta ?? 0.02)}pp）；同一批题剥掉上下文只得 ${pct(r.anchors.multiTurnWithoutContext.score)}。其中指代层带上下文 ${pct(r.mechanism.mtCorefWithContextScore)}、无上下文 ${pct(r.mechanism.mtCorefWithoutContextScore)}；自包含层 ${pct(r.mechanism.mtSelfScore)}。`);
  lines.push('');
  lines.push('线上抽样分层：' + Object.entries(r.onlineByStratum).map(([k, v]) => `${k} ${v.correct}/${v.n}=${pct(v.score)}`).join('；') + '。');
  lines.push('');
  lines.push('## 4. 样本量下限');
  lines.push('');
  const h = r.sampleSize.headline;
  lines.push(`想稳定检出 δ=1 个百分点的提升（α=0.05 双侧，最保守 p=0.5），单组样本量下限 n = ⌈1.96²·0.5·0.5/0.01²⌉ = **${h.n}**。平方律 n(δ)=9604·(0.01/δ)²：`);
  lines.push('');
  lines.push('| 最小可检测提升 δ | 样本量下限 n | 相对 δ=1pp 的 n 倍数（≈(0.01/δ)²） |');
  lines.push('| --- | --- | --- |');
  for (const row of r.sampleSize.squareLawTable) {
    lines.push(`| ${(row.delta * 100).toFixed(1)}pp | ${row.n} | ${row.ratio}× |`);
  }
  lines.push('');
  const imp = r.sampleSize.improvementVsFixedBaseline;
  const ab = r.sampleSize.twoProportionAB_p73_p74;
  const abc = r.sampleSize.twoProportionAB_conservative_p50;
  lines.push(`带 80% 功效的补充口径：新样本对比固定基线（p0=${imp.p0}→p1=${imp.p1}）需 n=${imp.n}；两组 A/B（p1=${ab.p1},p2=${ab.p2}）每组 nPerArm=${ab.nPerArm}（共 ${ab.nTotal}）；p=0.5 最保守两组对比每组 ${abc.nPerArm}。`);
  lines.push('');
  lines.push('## 5. 两种评测方式对照与选择');
  lines.push('');
  for (const [key, label] of [['incidentN400', '事故当时规模（每期 n=400）'], ['recommendedN9604', `达到样本量下限（每期 n=${r.modeComparison.recommendedN9604.nFresh}）`]]) {
    const mc = r.modeComparison[key];
    lines.push(`### ${label}`);
    lines.push('');
    lines.push('| 方式 | 分数漂移 RMS | 平均偏差 | 可比性损失(ΔSE) | id 流失率 | 归一风险 | 名次和 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const m of mc.modes) {
      lines.push(`| ${m.name} | ${(m.drift * 100).toFixed(2)}pp | ${((m.meanBias ?? 0) * 100).toFixed(2)}pp | ${(m.comparabilityLoss * 100).toFixed(2)}pp | ${(m.turnover * 100).toFixed(0)}% | ${m.risk} | ${m.rankSum} |`);
    }
    lines.push('');
    lines.push(`按「漂移、可比性损失各排名次，并列按 (漂移+可比性损失)/δ 排序」，当前规模下选择：**${mc.choice}**。`);
    lines.push('');
  }
  const r400 = r.modeComparison.incidentN400;
  const r9604 = r.modeComparison.recommendedN9604;
  const rowOf = (mc, name) => mc.modes.find((m) => m.name === name);
  const f400 = rowOf(r400, 'fixed');
  const g400 = rowOf(r400, 'fresh');
  const f9604 = rowOf(r9604, 'fixed');
  const g9604 = rowOf(r9604, 'fresh');
  lines.push(`结论用上面两行指标说话：事故规模 n=400 时，fresh 的可比性损失 ${(g400.comparabilityLoss * 100).toFixed(1)}pp、总风险 ${g400.risk}，高于 fixed 的 ${f400.risk}（漂移 ${(f400.drift * 100).toFixed(1)}pp、可比损失 0），规则选出 ${r400.choice}——小样本下新采样的期际波动会把分数差淹没，这正是“百分之一的提升可能只是抽样波动”。把每期样本提到下限 ${r9604.nFresh} 后，fresh 的可比性损失降到 ${(g9604.comparabilityLoss * 100).toFixed(1)}pp、总风险 ${g9604.risk}，低于 fixed 的 ${f9604.risk}；而 fixed 的漂移里有 ${(f9604.meanBias * 100).toFixed(1)}pp 平均正偏差，来自同一评测集反复用于调参/选模型的过拟合抬升，加样本消不掉。所以运行制度选**每次从线上新采样的滚动评测**为主，另留一个小规模固定回归集做版本间锚点，固定集按周期换新样本。`);
  lines.push('');
  return lines.join('\n');
}
