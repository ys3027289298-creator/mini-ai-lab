
// 分词与计数：中英混合、特殊符号、截断保语义
export function estimateTokens(text) {
  const s = String(text ?? '');
  let tokens = 0;
  for (const ch of s) {
    if (/[\u4e00-\u9fff]/.test(ch)) tokens += 1;
    else if (/\s/.test(ch)) tokens += 0;
    else tokens += 0.25;
  }
  return Math.ceil(tokens);
}

// 截断：按句子边界截，切断半个句子会让模型误解
export function truncateBySentence(text, maxTokens) {
  const s = String(text ?? '');
  if (estimateTokens(s) <= maxTokens) return { text: s, truncated: false };
  const parts = s.split(/(?<=[。！？.!?])/);
  let out = '';
  for (const p of parts) {
    if (estimateTokens(out + p) > maxTokens) break;
    out += p;
  }
  return { text: out, truncated: true };
}

// 保留尾部：对话场景最近的上下文最重要，截断该从头砍
export function truncateFromHead(text, maxTokens) {
  const s = String(text ?? '');
  if (estimateTokens(s) <= maxTokens) return { text: s, truncated: false };
  let out = '';
  for (let i = s.length - 1; i >= 0; i--) {
    if (estimateTokens(s[i] + out) > maxTokens) break;
    out = s[i] + out;
  }
  return { text: out, truncated: true };
}

// 预算分配：系统提示、历史、用户输入各有份额，超了要按比例砍
export function allocate(total, shares) {
  const sum = shares.reduce((a, s) => a + s.weight, 0);
  if (!(sum > 0) || total <= 0) return [];
  return shares.map((s) => ({ name: s.name, tokens: Math.floor((s.weight / sum) * total) }));
}
