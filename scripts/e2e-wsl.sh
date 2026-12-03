#!/bin/sh
# 端到端验证：启动 DSH 的 ops-web profile，确认插件与工具真的注册上了。
#
# 分两级：
#   1. 静态：dump-config 里没有 patch 警告，插件行存在；
#   2. 动态：用 headless 跑一次真实巡检（需要 DEEPSEEK_API_KEY），
#      检查报告是否落盘。
#
# 用法：sh scripts/e2e-wsl.sh [--with-llm]
set -eu

WITH_LLM=0
for arg in "$@"; do
  case "$arg" in
    --with-llm) WITH_LLM=1 ;;
    *) echo "未知参数: $arg" >&2; exit 2 ;;
  esac
done

PROFILE="${DSH_OPS_PROFILE:-ops-web}"
REPORT_DIR="${DSH_OPS_REPORT_DIR:-/var/dsh-ops/workspace/reports}"

echo "== 1. dump-config 无 patch 警告 =="
WARNINGS=$(dsh --profile "$PROFILE" --dump-config 2>&1 | grep -c 'not found' || true)
if [ "$WARNINGS" -ne 0 ]; then
  echo "✗ 有 $WARNINGS 条 patch 警告" >&2
  dsh --profile "$PROFILE" --dump-config 2>&1 | grep 'not found' >&2
  exit 1
fi
echo "✓ 无 patch 警告"

echo "== 2. 插件行在配置里 =="
if dsh --profile "$PROFILE" --dump-config 2>/dev/null | grep -q "@zzzc411/ops-sentinel"; then
  echo "✓ 插件行存在"
else
  echo "✗ 插件行缺失" >&2
  exit 1
fi

echo "== 3. 通用工具已关闭 =="
# 注意：dump 的一行是 `- id: X`、`name:`、可能还有 `config:` 多行，最后才是
# `disabled: true`。所以不能只看紧邻几行，要取到下一个 `- id:` 之前。
row_disabled() {
  awk -v target="- id: $1" '
    $0 == target { found = 1; next }
    found && /^- id:/ { exit }
    found && /disabled: true/ { print "yes"; exit }
    found && /disabled: false/ { print "no"; exit }
  ' /tmp/ops-dump.yml
}
dsh --profile "$PROFILE" --dump-config 2>/dev/null > /tmp/ops-dump.yml
for row in tool-bash tool-pwsh tool-fs tool-fs-search tool-web subprocess tool-subagent tool-workflow; do
  state=$(row_disabled "$row")
  case "$state" in
    yes) echo "✓ $row 已关闭" ;;
    no) echo "✗ $row 仍启用" >&2; FAILED=1 ;;
    *) echo "! $row 不在本 profile 里（跳过）" ;;
  esac
done

echo "== 4. sandbox 模式 =="
awk '/^- id: sandbox$/ { found = 1; next } found && /^- id:/ { exit } found { print }' /tmp/ops-dump.yml | grep -E 'defaultMode' || echo "! 未读到 defaultMode"

if [ "${FAILED:-0}" -eq 1 ]; then
  echo
  echo "✗ 有通用工具未被关闭" >&2
  exit 1
fi

if [ "$WITH_LLM" -eq 0 ]; then
  echo
  echo "静态验证完成。加 --with-llm 跑真实巡检（需要 DEEPSEEK_API_KEY）。"
  exit 0
fi

echo "== 5. 真实巡检 =="
: "${DEEPSEEK_API_KEY:?需要设置 DEEPSEEK_API_KEY}"
mkdir -p "$REPORT_DIR"
BEFORE=$(find "$REPORT_DIR" -name '*.md' 2>/dev/null | wc -l | tr -d ' ')
echo "巡检前报告数：$BEFORE"

set +e
timeout 300 dsh --profile headless --patch "/root/.dsh/profiles/$PROFILE/cordis.patch.yml" \
  "巡检这台服务器：查磁盘、进程、服务状态，然后调用 ops_report 写一份报告" 2>&1 | tail -40
STATUS=$?
set -e
echo "headless 退出码：$STATUS"

AFTER=$(find "$REPORT_DIR" -name '*.md' 2>/dev/null | wc -l | tr -d ' ')
echo "巡检后报告数：$AFTER"
if [ "$AFTER" -gt "$BEFORE" ]; then
  echo "✓ 产生了新报告"
  find "$REPORT_DIR" -name '*.md' -newer "$REPORT_DIR" 2>/dev/null | tail -3
else
  echo "✗ 没有新报告" >&2
  exit 1
fi
