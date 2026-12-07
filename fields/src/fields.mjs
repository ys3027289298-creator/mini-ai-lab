
// 字段化摘要：被裁掉的轮次压成摘要时，不能只保留话题，必须按业务场景保留指定字段。
// 事故背景：30 轮长对话里第 1 轮说过「青霉素过敏」，旧摘要只压话题（「聊了用药和症状」），
// 事实与数字全丢；客服场景里「明天发货」「48 小时内回复」这类承诺也会被压没。
// 解法：字段清单由业务场景定出，抽取器按 schema 抽事实/数字/诉求/承诺，每条带原始轮次。
// 纯规则、无随机、无 IO —— 同一段对话抽取两次结果完全一致。

export const SCENARIOS = {
  medical: {
    label: '医疗健康',
    fields: [
      { key: 'allergy', label: '过敏史' },
      { key: 'condition', label: '病史/诊断' },
      { key: 'medication', label: '用药' },
      { key: 'number', label: '关键数值' },
      { key: 'symptom', label: '症状' },
    ],
  },
  service: {
    label: '客服',
    fields: [
      { key: 'request', label: '诉求' },
      { key: 'promise', label: '承诺' },
      { key: 'order', label: '订单号' },
    ],
  },
};

// 归一化用于核对：去空白/标点、拉丁小写；数字与中文保留
export function normalizeValue(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s，。、；：！？,.!?:;""''「」『』（）()\[\]【】~～·-]/g, '');
}

function splitSentences(text) {
  return String(text ?? '')
    .split(/(?<=[。！？!?；;])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function uniqPush(arr, x) {
  if (x && !arr.includes(x)) arr.push(x);
}

// ---------- 医疗：过敏史 ----------
const ALLERGY_GENERIC = new Set([
  '药物', '药品', '食物', '东西', '什么', '这个', '那个', '情况', '反应', '体质', '其他', '其它',
  '多种', '严重', '轻度', '中度', '一般', '一些', '任何', '所有', '啥', '哪', '过敏原',
]);
const FILLER_LEAD = /^[我你他她它咱们对关于有是存在既往以前之前曾经记得的了和与吃喝用买想]+/;

const NEG_ALLERGY_RE = /((?:没有|没|无|未|否认|从来没有|从没)\s*([一-龥A-Za-z0-9]{0,12}?)\s*过敏(?:史|反应|体质)?)/g;
const BUGUOLV_RE = /([一-龥A-Za-z0-9]{1,12}?)\s*不\s*过敏/g;
const POS_ALLERGY_RES = [
  /对\s*([一-龥A-Za-z0-9]{1,12}?)\s*过敏(?:史|反应|体质)?/g,
  /([一-龥A-Za-z0-9]{2,12}?)\s*过敏史/g,
  /([一-龥A-Za-z0-9]{2,12}?)\s*过敏(?:反应|体质)?/g,
  /过敏史\s*[是为：:]\s*([一-龥A-Za-z0-9]{1,12})/g,
];

function cleanSubstance(raw) {
  return String(raw ?? '').replace(FILLER_LEAD, '').trim();
}

function extractAllergy(text) {
  const out = [];
  for (const sent of splitSentences(text)) {
    // 先记否定 span：否定句里的过敏不能当成阳性事实
    const negSpans = [];
    for (const m of sent.matchAll(NEG_ALLERGY_RE)) {
      negSpans.push([m.index, m.index + m[0].length]);
      const sub = cleanSubstance(m[2]);
      out.push({ field: 'allergy', value: !sub || ALLERGY_GENERIC.has(sub) ? '无' : sub, negated: true, detail: m[0] });
    }
    for (const m of sent.matchAll(BUGUOLV_RE)) {
      negSpans.push([m.index, m.index + m[0].length]);
      out.push({ field: 'allergy', value: cleanSubstance(m[1]), negated: true, detail: m[0] });
    }
    const inNegSpan = (idx, len = 0) => negSpans.some(([a, b]) => idx < b && idx + len > a);
    for (const re of POS_ALLERGY_RES) {
      for (const m of sent.matchAll(re)) {
        // 与否定 span 相交（含「我没有…」这种起点提前一个字的匹配），或匹配文本本身含否定词
        if (inNegSpan(m.index, m[0].length)) continue;
        if (/(没有|没|无|未|否认|不)/.test(m[0])) continue;
        const sub = cleanSubstance(m[1]);
        if (!sub || ALLERGY_GENERIC.has(sub) || sub.length < 1) continue;
        // 局部否定词兜底（如「青霉素？不过敏」）
        const before = sent.slice(Math.max(0, m.index - 6), m.index);
        if (/(没有|没|无|未|否认|不)/.test(before) && !/[，。；,;]/.test(before)) continue;
        out.push({ field: 'allergy', value: sub, negated: false, detail: m[0] });
      }
    }
  }
  return out;
}

// ---------- 医疗：病史/诊断（词表 + 病名后缀，避免把「青霉素过敏史」误当病史） ----------
const CONDITION_LEXICON = [
  '高血压', '低血压', '糖尿病', '冠心病', '心绞痛', '心脏病', '哮喘', '支气管炎', '肺炎', '慢阻肺',
  '慢性胃炎', '胃炎', '胃溃疡', '肝炎', '乙肝', '脂肪肝', '肾炎', '肾病', '关节炎', '风湿',
  '颈椎病', '腰椎间盘突出', '抑郁症', '焦虑症', '失眠症', '过敏体质', '甲状腺结节', '甲亢', '甲减',
  '高血脂', '高尿酸', '痛风', '贫血', '扁桃体发炎', '扁桃体炎',
];
const CONDITION_SUFFIX_RE = /([一-龥A-Za-z0-9]{2,12}?(?:高血压|低血压|糖尿病|冠心病|心绞痛|哮喘|支气管炎|肺炎|胃炎|肠炎|肝炎|肾炎|关节炎|颈椎病|痛风|高血脂|高尿酸|贫血|结石|增生|突出|衰竭|综合征))/g;

function extractCondition(text) {
  // 业务词表即 schema：只认清单内的诊断/病史，避免后缀正则把「我有」「我母亲有」当前缀一起捕获
  const out = [];
  const found = new Set();
  const lex = new RegExp(CONDITION_LEXICON.map(escapeRegExp).sort((a, b) => b.length - a.length).join('|'), 'g');
  for (const m of text.matchAll(lex)) found.add(m[0]);
  for (const value of found) out.push({ field: 'condition', value });
  return out;
}

// ---------- 医疗：用药（药名词表 + 用法/剂量语境，单纯作为过敏例子提到的药不算在用） ----------
export const DRUG_LEXICON = [
  '阿莫西林胶囊', '阿莫西林', '青霉素V钾', '青霉素', '氨苄西林', '头孢克肟', '头孢氨苄', '头孢拉定',
  '头孢呋辛', '头孢曲松', '头孢', '阿奇霉素', '罗红霉素', '红霉素', '左氧氟沙星', '诺氟沙星',
  '布洛芬缓释胶囊', '布洛芬', '对乙酰氨基酚', '阿司匹林', '氯雷他定', '西替利嗪', '甲硝唑', '替硝唑',
  '蒙脱石散', '奥美拉唑', '雷贝拉唑', '硝苯地平', '氨氯地平', '缬沙坦', '氯沙坦', '二甲双胍',
  '格列美脲', '胰岛素', '阿托伐他汀', '瑞舒伐他汀', '止咳糖浆', '氨溴索', '右美沙芬', '生理盐水',
];
const DRUG_RE = new RegExp(DRUG_LEXICON.map(escapeRegExp).sort((a, b) => b.length - a.length).join('|'), 'g');
const USAGE_CTX_RE = /(服用|吃|在用|一直在用|长期吃|常开|开了|开具|处方|买了|买回|家里有|家中有|家里备|备了|囤了|注射|输液|打了|用药|换药|停了|减量|加量|剂量|每次|用法)/;
const DOSE_RE = /(\d+(?:\.\d+)?\s*(?:mg|毫克|g|克|ml|毫升|片|粒|袋|支|喷)(?:\s*\/\s*(?:次|日|天))?)/;
const FREQ_RE = /((?:每天|每日|一天|早晚|早上|晚上|睡前|饭后|饭前)[^，。；!?]{0,10}?\d+(?:\.\d+)?\s*(?:片|粒|mg|毫克|ml|袋)?)/;

function extractMedication(text) {
  const out = [];
  for (const sent of splitSentences(text)) {
    // 剂量/频次是要保住的数字事实，作为结构化 detail 渲染进摘要
    const detail = [sent.match(DOSE_RE)?.[1] ?? '', sent.match(FREQ_RE)?.[1] ?? ''].filter(Boolean).join('，');
    // 用法语境按分句判定：「我对青霉素过敏」这类过敏举例句里的药不能算在用药物
    const clauses = sent.split(/[，。；、,;!?！？]/).map((s) => s.trim()).filter(Boolean);
    const emitted = new Set();
    for (const clause of clauses) {
      const drugs = [...clause.matchAll(DRUG_RE)].map((m) => m[0]);
      if (!drugs.length || !USAGE_CTX_RE.test(clause)) continue;
      for (const drug of new Set(drugs)) {
        if (emitted.has(drug)) continue;
        emitted.add(drug);
        out.push({ field: 'medication', value: drug, detail });
      }
    }
  }
  return out;
}

// ---------- 医疗：关键数值（带单位或医学标签，过滤轮次号/年份等噪声） ----------
const NUMBER_RULES = [
  { re: /(收缩压|高压)[^0-9]{0,8}(\d{2,3})\s*[\/／]\s*(\d{2,3})\s*(?:mmHg|毫米汞柱)?/g, fmt: (m) => `血压 ${m[2]}/${m[3]}mmHg` },
  { re: /(血压)[^0-9]{0,8}(\d{2,3})\s*[\/／]\s*(\d{2,3})\s*(?:mmHg|毫米汞柱)?/g, fmt: (m) => `血压 ${m[2]}/${m[3]}mmHg` },
  { re: /(舒张压|低压)[^0-9]{0,8}(\d{2,3})\s*(?:mmHg|毫米汞柱)?/g, fmt: (m) => `低压 ${m[2]}mmHg` },
  { re: /(空腹血糖|餐后血糖|血糖|葡萄糖)[^0-9]{0,10}(\d+(?:\.\d+)?)\s*(mmol\/L|mmol\/l|毫摩尔每升|mg\/dL)?/g, fmt: (m) => `${m[1]} ${m[2]}${m[3] ?? 'mmol/L'}` },
  { re: /(心率|脉搏)[^0-9]{0,8}(\d{2,3})\s*(次\/分|次\/min|bpm)?/g, fmt: (m) => `${m[1]} ${m[2]}次/分` },
  { re: /(体温)[^0-9]{0,8}(\d{1,2}(?:\.\d)?)\s*(℃|°C|摄氏度|度)?/g, fmt: (m) => `体温 ${m[2]}℃` },
  { re: /(我今年|今年|年龄)[^0-9]{0,6}(\d{1,3})\s*岁/g, fmt: (m) => `年龄 ${m[2]}岁` },
];
const GENERIC_UNIT_RE = /(\d+(?:\.\d+)?)\s*(mmHg|mmol\/L|mg\/dL|mg|毫克|g|克|ml|毫升|℃|°C)/g;
const NUMBER_LABEL_WINDOW = /(血压|血糖|葡萄糖|心率|脉搏|体温|温度|剂量|用量|体重)/;

function extractNumber(text) {
  const out = [];
  const seen = new Set();
  const spans = []; // 专用规则已覆盖的匹配区间，通用单位规则不得再切出碎片
  const add = (value) => { const k = normalizeValue(value); if (k && !seen.has(k)) { seen.add(k); out.push({ field: 'number', value }); } };
  for (const rule of NUMBER_RULES) {
    for (const m of text.matchAll(rule.re)) {
      spans.push([m.index, m.index + m[0].length]);
      add(rule.fmt(m));
    }
  }
  const overlaps = (idx, len) => spans.some(([a, b]) => idx < b && idx + len > a);
  for (const m of text.matchAll(GENERIC_UNIT_RE)) {
    if (overlaps(m.index, m[0].length)) continue;
    const before = text.slice(Math.max(0, m.index - 12), m.index);
    const label = before.match(NUMBER_LABEL_WINDOW)?.[1];
    if (label) add(`${label} ${m[1]}${m[2]}`);
  }
  return out;
}

// ---------- 医疗：症状（词表 + 持续时间） ----------
const SYMPTOM_LEXICON = [
  '扁桃体发炎', '扁桃体炎', '咳嗽', '咳痰', '黄痰', '白痰', '发烧', '发热', '低烧', '高烧',
  '头痛', '头疼', '头晕', '胸闷', '胸痛', '心悸', '腹痛', '肚子痛', '腹泻', '拉肚子', '呕吐',
  '恶心', '皮疹', '瘙痒', '发痒', '水肿', '浮肿', '失眠', '睡不着', '乏力', '没力气', '咽痛',
  '嗓子疼', '喉咙痛', '鼻塞', '流鼻涕', '打喷嚏',
];
const DURATION_RE = /(\d+|[一二两三四五六七八九十]+)\s*(天|日|周|小时)/;

function extractSymptom(text) {
  const out = [];
  const lex = new RegExp(SYMPTOM_LEXICON.map(escapeRegExp).sort((a, b) => b.length - a.length).join('|'), 'g');
  for (const sent of splitSentences(text)) {
    const hits = new Set([...sent.matchAll(lex)].map((m) => m[0]));
    const dur = sent.match(DURATION_RE)?.[0] ?? '';
    for (const value of hits) out.push({ field: 'symptom', value, detail: dur || undefined });
  }
  return out;
}

// ---------- 客服：诉求 ----------
const REQUEST_RULES = [
  { value: '退款', re: /退款|退费|退钱/ },
  { value: '退货', re: /退货|退回(?:商品|货物|包裹)|七天无理由/ },
  { value: '换货', re: /换货|换一个|更换(?:商品|款式|尺码|颜色|规格)/ },
  { value: '取消订单', re: /取消订单|取消(?:下单|购买|这笔)|不要了|撤单/ },
  { value: '修改地址', re: /改(?:一下)?(?:收货)?地址|修改地址|更换地址|地址改/ },
  { value: '修改手机号', re: /改(?:一下)?手机号|更换手机号|修改手机号码|换绑手机/ },
  { value: '催发货', re: /催(?:一下)?发货|怎么还没发货|怎么还不发货|尽快发货|赶紧发货|什么时候发货|何时发货/ },
  { value: '开发票', re: /开发票|开具发票|补开发票|发票/ },
  { value: '赔偿', re: /赔偿|补偿|赔付/ },
  { value: '投诉', re: /投诉|举报|维权/ },
  { value: '转人工', re: /转人工|人工客服|找人工|接人工|真人客服/ },
  { value: '维修', re: /维修|保修|售后修理/ },
  { value: '上门取件', re: /上门取件|预约取件|快递上门取/ },
];

function extractRequest(text) {
  const out = [];
  for (const rule of REQUEST_RULES) {
    const m = text.match(rule.re);
    if (m) out.push({ field: 'request', value: rule.value, detail: text.slice(Math.max(0, m.index - 6), m.index + m[0].length + 12).trim().slice(0, 30) });
  }
  return out;
}

// ---------- 客服：承诺（时限 + 动作， canonical 成「明天发货」「48小时内回复」） ----------
const CN_NUM = '(?:\\d+|[一二两三四五六七八九十]+)';
const DEADLINE = `(?:今天|今晚|今天内|明天(?:上午|下午|早上|晚上|之前)?|后天|本周内?|下周[一二三四五六日天]?|${CN_NUM}\\s*(?:小时|分钟|个工作日|工作日|天|日|周))(?:之内|以内|内|之前|以前|前)?`;
// 承诺动作：时限后真正发生的行为；「安排」是动词引子不是动作本身，不收
const ACTION = '(发货|寄出|发出|送达|送到|派送|回复|答复|回电|处理|退款|退回|到账|赔偿|上门|联系您|给您联系|补发|换货)';
// 规则一（主）：时限 + 动作，规范化成「明天发货」「48小时内回复」
const PROMISE_DEADLINE_RE = new RegExp(`(${DEADLINE})[^，。；!?]{0,12}?${ACTION}`, 'g');
// 规则二（补）：明确的承诺言语动词 + 动作（无时限也保留，如「我保证处理」）
const PROMISE_SPEECH_RE = /(承诺|保证|答应)[^，。；!?]{0,16}?(发货|寄出|回复|答复|处理|退款|到账|赔偿|上门|联系)/g;

function extractPromise(text) {
  const out = [];
  const seen = new Set();
  const add = (value, detail) => {
    const key = normalizeValue(value);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({ field: 'promise', value, detail: String(detail ?? '').slice(0, 40) });
  };
  for (const m of text.matchAll(PROMISE_DEADLINE_RE)) {
    add(`${m[1]}${m[m.length - 1]}`.replace(/\s+/g, ''), m[0]);
  }
  for (const m of text.matchAll(PROMISE_SPEECH_RE)) {
    add(`${m[1]}${m[2]}`, m[0]);
  }
  return out;
}

// ---------- 客服：订单号 ----------
const ORDER_RES = [
  /订单(?:号|编号|号码)?[是为：:\s]*([A-Za-z0-9][A-Za-z0-9-]{5,23})/g,
  /单号[是为：:\s]*([A-Za-z0-9-]{6,24})/g,
  /\b(?:ORD|DD|NO|TK|SF|YT|JD)[-_]?\d{6,}[A-Za-z0-9-]*/g,
  /(?<!\d)\d{10,}(?!\d)/g,
];

function extractOrder(text) {
  const out = [];
  const seen = new Set();
  const spans = []; // 已采纳匹配区间：ORD 前缀码与其内部数字段不得重复出条
  const overlaps = (idx, len) => spans.some(([a, b]) => idx < b && idx + len > a);
  for (const re of ORDER_RES) {
    for (const m of text.matchAll(re)) {
      if (overlaps(m.index, m[0].length)) continue;
      const value = m[1] ?? m[0];
      const key = normalizeValue(value);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      spans.push([m.index, m.index + m[0].length]);
      out.push({ field: 'order', value });
    }
  }
  return out;
}

const EXTRACTORS = {
  allergy: extractAllergy,
  condition: extractCondition,
  medication: extractMedication,
  number: extractNumber,
  symptom: extractSymptom,
  request: extractRequest,
  promise: extractPromise,
  order: extractOrder,
};

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function roundOf(turn, index) {
  const r = Number(turn?.round ?? turn?.no ?? turn?.id);
  return Number.isInteger(r) && r > 0 ? r : index + 1;
}

function isIncomplete(turn) {
  return turn?.interrupted === true || turn?.complete === false || turn?.status === 'incomplete' || turn?.status === 'interrupted';
}

// 主入口：抽取并按 (字段, 值, 否定) 合并跨轮重复，保留全部出处轮次
export function extractFields(turns, scenarioId = 'medical', { includeIncomplete = false } = {}) {
  const schema = SCENARIOS[scenarioId] ?? SCENARIOS.medical;
  const fieldOrder = new Map(schema.fields.map((f, i) => [f.key, i]));
  const merged = new Map();
  const list = Array.isArray(turns) ? turns : [];
  list.forEach((turn, i) => {
    if (!includeIncomplete && isIncomplete(turn)) return; // 打断的半句话不进字段摘要
    const round = roundOf(turn, i);
    const text = String(turn?.text ?? '');
    const role = turn?.role ?? 'unknown';
    for (const key of schema.fields.map((f) => f.key)) {
      const found = EXTRACTORS[key]?.(text) ?? [];
      for (const it of found) {
        const neg = it.negated === true;
        const dedupKey = `${key}|${normalizeValue(it.value)}|${neg ? 'neg' : 'pos'}`;
        const cur = merged.get(dedupKey);
        if (cur) {
          uniqPush(cur.rounds, round);
          uniqPush(cur.roles, role);
        } else {
          merged.set(dedupKey, {
            field: key,
            value: it.value,
            negated: neg,
            detail: it.detail ?? '',
            rounds: [round],
            roles: [role],
            _order: fieldOrder.get(key) ?? 99,
          });
        }
      }
    }
  });
  const items = [...merged.values()].sort((a, b) => (a._order - b._order) || (a.rounds[0] - b.rounds[0]));
  for (const it of items) delete it._order;
  return { scenario: schema === SCENARIOS.medical && scenarioId !== 'medical' ? scenarioId : scenarioId, label: schema.label, items };
}

function displayItem(it, labelOf) {
  const label = labelOf(it.field);
  let value;
  if (it.field === 'allergy' && it.negated) value = it.value === '无' ? '无药物过敏史' : `否认${it.value}过敏`;
  else value = it.value;
  // 用药剂量/频次、症状持续时间是必须保住的数字事实，随字段一起渲染
  if ((it.field === 'medication' || it.field === 'symptom') && it.detail) value = `${value}（${it.detail}）`;
  return { label, text: `${label}：${value}（第${it.rounds.join('、')}轮）` };
}

// 生成塞回上下文的字段摘要文本；refs 是摘要覆盖到的原始轮次
export function buildFieldSummary(turns, scenarioId = 'medical', opts = {}) {
  const extraction = extractFields(turns, scenarioId, opts);
  const schema = SCENARIOS[extraction.scenario] ?? SCENARIOS.medical;
  const labelOf = (key) => schema.fields.find((f) => f.key === key)?.label ?? key;
  if (!extraction.items.length) return { scenario: extraction.scenario, label: extraction.label, text: '', refs: [], items: [] };
  const lines = extraction.items.map((it) => `- ${displayItem(it, labelOf).text}`);
  const text = `【${extraction.label}场景·字段摘要｜保留${schema.fields.map((f) => f.label).join('、')}｜括号内为原始轮次】\n${lines.join('\n')}`;
  const refs = [...new Set(extraction.items.flatMap((it) => it.rounds))].sort((a, b) => a - b);
  return { scenario: extraction.scenario, label: extraction.label, text, refs, items: extraction.items };
}

// ---------- 核对与误差度量 ----------
export function fieldMatches(pred, gold) {
  if (pred.field !== gold.field) return false;
  if ((pred.negated === true) !== (gold.negated === true)) return false;
  const p = normalizeValue(pred.value);
  const g = normalizeValue(gold.value);
  if (!g) return true;
  if (p === g) return true;
  if (p && g && (p.includes(g) || g.includes(p))) return true;
  // 数字事实： gold 里的数字都要在 pred 中出现（如血压 138/86）
  const pn = p.match(/\d+(?:\.\d+)?/g) ?? [];
  const gn = g.match(/\d+(?:\.\d+)?/g) ?? [];
  if (gn.length && pn.length && gn.every((n) => pn.includes(n))) return true;
  // 抽取项带 detail（剂量/语境）时，gold 值可能落在 detail 里
  const pd = normalizeValue(pred.detail);
  if (pd && (pd.includes(g) || g.includes(pd))) return true;
  return false;
}

// 贪心匹配：返回 TP/FP/FN 与未匹配明细
export function matchFieldItems(predItems, goldItems) {
  const used = new Set();
  const tp = [];
  for (const gold of goldItems) {
    const idx = predItems.findIndex((p, i) => !used.has(i) && fieldMatches(p, gold));
    if (idx >= 0) { used.add(idx); tp.push({ pred: predItems[idx], gold }); }
  }
  const fp = predItems.filter((_, i) => !used.has(i));
  const matchedGold = new Set(tp.map((t) => t.gold));
  const fn = goldItems.filter((g) => !matchedGold.has(g));
  const denom = tp.length + fp.length + fn.length;
  return {
    tp: tp.length, fp: fp.length, fn: fn.length,
    errorRate: denom ? (fp.length + fn.length) / denom : 0,
    precision: tp.length + fp.length ? tp.length / (tp.length + fp.length) : 1,
    recall: tp.length + fn.length ? tp.length / (tp.length + fn.length) : 1,
    matched: tp, spurious: fp, missing: fn,
  };
}

// 批量用例：cases = [{ name, scenario, turns, gold: [{field, value, negated?}] }]
export function evaluateFields(cases) {
  const rows = [];
  let TP = 0, FP = 0, FN = 0;
  for (const c of cases) {
    const summary = buildFieldSummary(c.turns, c.scenario ?? 'medical', c.opts ?? {});
    const m = matchFieldItems(summary.items, c.gold ?? []);
    TP += m.tp; FP += m.fp; FN += m.fn;
    rows.push({ name: c.name, ...m });
  }
  const denom = TP + FP + FN;
  return {
    rows, tp: TP, fp: FP, fn: FN,
    errorRate: denom ? (FP + FN) / denom : 0,
    precision: TP + FP ? TP / (TP + FP) : 1,
    recall: TP + FN ? TP / (TP + FN) : 1,
  };
}
