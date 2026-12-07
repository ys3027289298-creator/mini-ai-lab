// 字段摘要验收语料：每条用例给出对话轮次与标注的应保留字段（gold）。
// gold 按「抽取器应当抽到的全部真实字段」标注，因此误差同时计漏抽（FN）与多抽（FP）。
// 这些用例也是 context/bench/acceptance.mjs 三条误差线之一的数据源。

export const FIELD_CASES = [
  {
    name: '医疗-青霉素过敏',
    scenario: 'medical',
    turns: [
      { round: 1, role: 'user', text: '医生，我第一次来，我对青霉素过敏，小时候打针起过皮疹。' },
      { round: 2, role: 'assistant', text: '好的，我记下了，青霉素类药物您都要避免。' },
    ],
    gold: [
      { field: 'allergy', value: '青霉素' },
      { field: 'symptom', value: '皮疹' },
    ],
  },
  {
    name: '医疗-否认药物过敏',
    scenario: 'medical',
    turns: [
      { round: 1, role: 'user', text: '我没有药物过敏史，以前吃药都正常。' },
    ],
    gold: [
      { field: 'allergy', value: '无', negated: true },
    ],
  },
  {
    name: '医疗-血压血糖心率数值',
    scenario: 'medical',
    turns: [
      { round: 5, role: 'user', text: '我上周在家量的血压是138/86mmHg，空腹血糖7.2mmol/L，心率92次/分。' },
    ],
    gold: [
      { field: 'number', value: '血压 138/86mmHg' },
      { field: 'number', value: '空腹血糖 7.2mmol/L' },
      { field: 'number', value: '心率 92次/分' },
    ],
  },
  {
    name: '医疗-高血压用药剂量',
    scenario: 'medical',
    turns: [
      { round: 7, role: 'user', text: '我有高血压三年了，一直在吃硝苯地平，每次5mg，每天一次。' },
    ],
    gold: [
      { field: 'condition', value: '高血压' },
      { field: 'medication', value: '硝苯地平' },
    ],
  },
  {
    name: '医疗-咳嗽发热体温',
    scenario: 'medical',
    turns: [
      { round: 18, role: 'user', text: '我咳嗽三天了，还有点发烧，今天量体温38.2℃。' },
    ],
    gold: [
      { field: 'symptom', value: '咳嗽' },
      { field: 'symptom', value: '发烧' },
      { field: 'number', value: '体温 38.2℃' },
    ],
  },
  {
    name: '医疗-过敏史中提到的药不归用药',
    scenario: 'medical',
    turns: [
      { round: 1, role: 'user', text: '我对青霉素过敏，以前吃阿莫西林起过皮疹。' },
    ],
    gold: [
      { field: 'allergy', value: '青霉素' },
      { field: 'medication', value: '阿莫西林' },
      { field: 'symptom', value: '皮疹' },
    ],
  },
  {
    name: '医疗-家属糖尿病与二甲双胍',
    scenario: 'medical',
    turns: [
      { round: 9, role: 'user', text: '我母亲有糖尿病，空腹血糖8.9mmol/L，一直在吃二甲双胍，每次0.5g。' },
    ],
    gold: [
      { field: 'condition', value: '糖尿病' },
      { field: 'number', value: '空腹血糖 8.9mmol/L' },
      { field: 'medication', value: '二甲双胍' },
    ],
  },
  {
    name: '客服-退款诉求与订单号',
    scenario: 'service',
    turns: [
      { round: 1, role: 'user', text: '你好，我要退款，订单号是 ORD20261208001，东西一直没收到。' },
      { round: 2, role: 'assistant', text: '好的，退款申请已提交，退款会在48小时内到账。' },
    ],
    gold: [
      { field: 'request', value: '退款' },
      { field: 'order', value: 'ORD20261208001' },
      { field: 'promise', value: '48小时内到账' },
    ],
  },
  {
    name: '客服-退货与明天发货承诺',
    scenario: 'service',
    turns: [
      { round: 3, role: 'user', text: '我想退货，尺码不合适。' },
      { round: 4, role: 'assistant', text: '好的，退货流程已开启，仓库明天安排发货。' },
    ],
    gold: [
      { field: 'request', value: '退货' },
      { field: 'promise', value: '明天发货' },
    ],
  },
  {
    name: '客服-改地址与今天内回复',
    scenario: 'service',
    turns: [
      { round: 1, role: 'user', text: '帮我改一下收货地址，新地址是上海市浦东新区路88号。' },
      { round: 2, role: 'assistant', text: '地址已修改，我们会在今天内给您回复确认。' },
    ],
    gold: [
      { field: 'request', value: '修改地址' },
      { field: 'promise', value: '今天内回复' },
    ],
  },
  {
    name: '客服-催发货投诉转人工与24小时答复',
    scenario: 'service',
    turns: [
      { round: 1, role: 'user', text: '怎么还不发货？我要投诉，转人工！' },
      { round: 2, role: 'assistant', text: '抱歉让您久等，我马上为您处理，24小时内给您答复。' },
    ],
    gold: [
      { field: 'request', value: '催发货' },
      { field: 'request', value: '投诉' },
      { field: 'request', value: '转人工' },
      { field: 'promise', value: '24小时内答复' },
    ],
  },
  {
    name: '客服-裸长数字单号',
    scenario: 'service',
    turns: [
      { round: 1, role: 'user', text: '我的单号 880123456789 到哪了？' },
    ],
    gold: [
      { field: 'order', value: '880123456789' },
    ],
  },
];
