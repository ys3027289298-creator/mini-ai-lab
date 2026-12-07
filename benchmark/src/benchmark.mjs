
// 评测：用例、通过率、耗时、回归
export function run(cases, predict) {
  const results = cases.map((c) => {
    const got = predict(c.input);
    return { id: c.id, got, want: c.want, pass: got === c.want };
  });
  const pass = results.filter((r) => r.pass).length;
  return { results, pass, total: results.length, rate: results.length ? pass / results.length : 0 };
}

// 回归：本次通过的用例里有上次没通过的要看，上次通过这次没通过的是回归
export function regress(prev, now) {
  const broke = now.results.filter((r) => {
    const p = prev.results.find((x) => x.id === r.id);
    return p && p.pass && !r.pass;
  });
  return { broke: broke.map((r) => r.id), count: broke.length };
}

// 耗时：单个用例的耗时求和，平均耗时等于总和除以用例数
export function timing(samples) {
  const total = samples.reduce((a, b) => a + b, 0);
  return { total, avg: samples.length ? Math.round(total / samples.length) : 0 };
}

// 阈值：通过率低于门槛就不许上线，门槛由业务的风险定出
export function gate(result, min = 0.95) {
  return { pass: result.rate >= min, rate: result.rate, min };
}
