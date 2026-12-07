#!/usr/bin/env bash
# simplify（技术文档简化：逻辑/精度/层次三判据）反馈任务的一键验证：
#   1) 全仓 node:test 自检（既有全部模块 + simplify 新增 29 个反馈回归）
#   2) 双路线指标评估：平均句长/生僻词占比两个除法指标 + 第三维度门槛，
#      写出 artifacts/simplify-eval.json
#   3) simplify 故事级核验：三起事故复现 + 修复契约 + 版本表链路，
#      写出 artifacts/simplify-verification.json
# 任一步失败即非 0 退出。
set -euo pipefail
cd "$(dirname "$0")"

echo "==> [1/3] 全量单元测试 (node --test)"
node --test

echo
echo "==> [2/3] 双路线指标评估 (node simplify/eval/evaluate.mjs)"
node simplify/eval/evaluate.mjs

echo
echo "==> [3/3] simplify 故事级核验 (node simplify/verify.mjs)"
node simplify/verify.mjs

echo
echo "verify.sh: 全部通过"
