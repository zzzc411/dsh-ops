#!/bin/sh
# 端到端验证：确认 ops-web profile 的配置树符合预期。
#
# 检查：
#   1. dump-config 无 patch 警告；
#   2. 插件行存在、带 name、config 生效；
#   3. 无关工具已关闭；
#   4. shell 链完整（subprocess 与 tool-bash 都在）；
#   5. sandbox 是 workspace-write。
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
DUMP=/tmp/ops-dump.yml
ERR=/tmp/ops-dump.err
FAILED=0
PLUGIN_ID='@zzzc411/ops-sentinel'

dsh --profile "$PROFILE" --dump-config > "$DUMP" 2> "$ERR" || true

# 取一个顶层配置行（`- id: X` 或 `- id: 'X'`）到下一个顶层行之间的全部内容。
# 用 index() 而不是正则：把带引号的 id 塞进 awk -v 的正则会被嵌套引号吃掉，
# 匹配静默失效。只看紧邻几行则会漏掉 `name:`、`config:` 之后才出现的 `disabled`。
row_block() {
  awk -v plain="- id: $1" -v quoted="- id: '$1'" '
    (index($0, plain) == 1 || index($0, quoted) == 1) { found = 1; print; next }
    found && index($0, "- id:") == 1 { exit }
    found { print }
  ' "$DUMP"
}

row_state() {
  block=$(row_block "$1")
  if [ -z "$block" ]; then echo missing; return; fi
  if echo "$block" | grep -q '^  disabled: true'; then echo disabled; else echo enabled; fi
}

report() {
  label=$1
  wanted=$2
  state=$(row_state "$label")
  case "$state:$wanted" in
    disabled:disabled) echo "✓ $label 已关闭" ;;
    enabled:enabled) echo "✓ $label 保持启用" ;;
    disabled:enabled) echo "✗ $label 被关闭，但插件需要它" >&2; FAILED=1 ;;
    enabled:disabled) echo "✗ $label 仍启用" >&2; FAILED=1 ;;
    missing:*) echo "! $label 不在本 profile 里" ;;
  esac
}

echo "== 1. 无 patch 警告 =="
if grep -q 'patch: entry' "$ERR"; then
  echo "✗ 有 patch 警告：" >&2
  grep 'patch: entry' "$ERR" >&2
  FAILED=1
else
  echo "✓ 无 patch 警告"
fi

echo "== 2. 插件行 =="
BLOCK=$(row_block "$PLUGIN_ID")
if [ -z "$BLOCK" ]; then
  echo "✗ 插件行缺失" >&2
  FAILED=1
else
  echo "✓ 插件行存在"
  if echo "$BLOCK" | grep -q '^  name:'; then
    echo "✓ 带 name 字段"
  else
    echo "✗ 缺少 name 字段（兼容性 preflight 会崩溃）" >&2
    FAILED=1
  fi
  if echo "$BLOCK" | grep -q 'reportDir'; then
    echo "✓ config 已生效"
  else
    echo "! 没读到 reportDir" >&2
  fi
fi

echo "== 3. 无关工具已关闭 =="
report tool-pwsh disabled
report tool-fs disabled
report tool-fs-search disabled
report tool-web disabled
report tool-subagent disabled
report tool-workflow disabled

echo "== 4. shell 链完整 =="
# `subprocess` 的 disabled 是字面量，可以按 dump 断言。
report subprocess enabled
# `tool-bash` 的基础定义是 `disabled: !!js process.platform === 'win32'`，
# 而 `--dump-config` 阶段这个表达式不做真实求值，dump 会显示 `disabled: true`。
# 所以这里不断言 dump 的值，改为断言"本项目的 patch 没有显式关掉它"。
if grep -q '^- id: tool-bash' /root/.dsh/profiles/ops-web/cordis.patch.yml 2>/dev/null; then
  echo "✗ profile patch 显式关闭了 tool-bash，插件会停在 pending" >&2
  FAILED=1
else
  echo "✓ tool-bash 未被本项目显式关闭（dump 里的 disabled 来自未求值的平台表达式）"
fi

echo "== 5. sandbox 模式 =="
if row_block sandbox | grep -q 'workspace-write'; then
  echo "✓ workspace-write"
else
  echo "! 未读到 defaultMode: workspace-write" >&2
  FAILED=1
fi

if [ "$FAILED" -eq 1 ]; then
  echo
  echo "✗ 静态验证失败" >&2
  exit 1
fi
echo
echo "✓ 静态验证全部通过"

if [ "$WITH_LLM" -eq 0 ]; then
  echo "加 --with-llm 跑真实巡检（需要 DEEPSEEK_API_KEY）。"
  exit 0
fi

echo "== 6. 真实巡检 =="
: "${DEEPSEEK_API_KEY:?需要设置 DEEPSEEK_API_KEY}"
mkdir -p "$REPORT_DIR"
BEFORE=$(find "$REPORT_DIR" -name '*.md' 2>/dev/null | wc -l | tr -d ' ')
echo "巡检前报告数：$BEFORE"

set +e
timeout 300 dsh --profile "headless" \
  "巡检这台服务器：查磁盘、进程、服务状态，然后调用 ops_report 写一份报告" 2>&1 | tail -40
STATUS=$?
set -e
echo "headless 退出码：$STATUS"

AFTER=$(find "$REPORT_DIR" -name '*.md' 2>/dev/null | wc -l | tr -d ' ')
echo "巡检后报告数：$AFTER"
if [ "$AFTER" -gt "$BEFORE" ]; then
  echo "✓ 产生了新报告"
else
  echo "✗ 没有新报告" >&2
  exit 1
fi
