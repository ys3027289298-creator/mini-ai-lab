#!/usr/bin/env bash
# outline（文档目录）宽容解析修复任务的一键验证：
#   1) 全仓 node:test 自检（既有全部模块 + outline 新增故事回归）
#   2) 两路线指标评估：完整率/漏检率/作者负担/三项焦点误差率/确定性，
#      写出 artifacts/outline-eval.json
#   3) outline 故事级核验：三起客诉事故复现 + 修复契约 + 勾稽式，
#      写出 artifacts/outline-verification.json
# 任一步失败即非 0 退出。
set -euo pipefail
cd "$(dirname "$0")"

echo "==> [1/3] 全量单元测试 (node --test)"
node --test

echo
echo "==> [2/3] 两条路线指标评估 (node outline/eval/evaluate.mjs)"
node outline/eval/evaluate.mjs

echo
echo "==> [3/3] outline 故事级核验 (node outline/verify.mjs)"
node outline/verify.mjs

echo
echo "verify.sh: 全部通过"
