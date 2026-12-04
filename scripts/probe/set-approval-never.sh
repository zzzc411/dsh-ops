#!/bin/sh
# 给 profile 设 approval.policy = never，用于验证定时巡检是否因审批而卡住。
#
# 背景：`@deepseek-ai/dsh-user-approval` 的默认策略是
#   (DSH_PERMISSION_MODE ?? 'workspace-write') === 'danger-full-access' ? 'never' : 'ask'
# 也就是默认 `ask`。定时巡检无人值守，`ask` 会让需要审批的调用一直等。
#
# 用法：sh scripts/probe/set-approval-never.sh [on|off]
set -eu

MODE="${1:-on}"
PATCH="${DSH_OPS_PROFILE_PATCH:-$HOME/.dsh/profiles/ops-web/cordis.patch.yml}"

if [ ! -f "$PATCH" ]; then
  echo "找不到 $PATCH" >&2
  exit 1
fi

# 先移除旧的实验段（幂等）
sed -i '/# --- 实验：approval never ---/,$d' "$PATCH"

if [ "$MODE" = "on" ]; then
  cat >> "$PATCH" <<'YAML'
# --- 实验：approval never ---
# 定时巡检无人值守，ask 会让需要审批的调用一直等。验证完请删除本段。
- id: approval
  config:
    policy: never
YAML
  echo "已设置 approval.policy = never"
else
  echo "已移除实验段（恢复默认 ask）"
fi

echo "检查："
grep -A3 'id: approval' "$PATCH" || echo "  （patch 里没有 approval 行，用默认值）"
