//
// 默认配置：模型上限、价格、档位、缓存经济参数
// 价格单位为「每千 token 的相对货币单位」，数值只用于对照与重放，不绑定真实厂商
//

export const DEFAULT_CONFIG = {
  model: {
    // 取一个会产生真实预算压力的窗口：文档总量大于输入预算，裁剪才会发生
    contextWindow: 8_000,
    maxOutput: 1_000, // 输出空间预留
    margin: 200,      // 安全余量（分词误差、工具消息等）
  },
  systemPrompt: {
    text: '你是文档问答助手。只依据给定片段回答，引用片段编号，区分事实与推断。' +
      '回答先给结论再给依据。若片段不足，明确说明缺失而不是编造。'.repeat(6),
  },
  // 输入预算内的目标份额（实际按优先级贪心，份额只用于切片评估口径）
  shares: { retrieval: 0.7, history: 0.2, user: 0.1 },
  fixedK: 4, // 固定条数策略的 K
  tolerance: 0.2,
  // 每 token 价格（相对货币单位）；与 tiers 的口径保持一致
  price: { input: 3 / 1000, output: 15 / 1000, cacheRead: 0.3 / 1000, cacheWrite: 3.75 / 1000 },
  cache: { ttl: Infinity, capacity: 256 },
  // 缓存经济参数（用于盈亏平衡与前缀规划）
  prefixEconomics: { writeSurcharge: 0.25, readFactor: 0.1 },
  gate: { minLen: 20 },
  tiers: [
    { name: 'lite', rank: 1, maxComplexity: 2, inputPrice: 0.5 / 1000, outputPrice: 1.5 / 1000 },
    { name: 'pro', rank: 2, maxComplexity: 5, inputPrice: 3 / 1000, outputPrice: 15 / 1000 },
    { name: 'max', rank: 3, maxComplexity: 99, inputPrice: 15 / 1000, outputPrice: 75 / 1000 },
  ],
};
