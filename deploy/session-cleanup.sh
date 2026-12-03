#!/bin/sh
# 删除旧的 DSH session 文件。
#
# 双重限制：
#   - 时间：删除超过 30 天未修改的文件；
#   - 数量：只保留最近 50 个中修改时间最新的。
#
# 用法：
#   session-cleanup.sh            # 实际删除
#   session-cleanup.sh --dry-run  # 只列出将被删除的文件
#
# 设计理由：.agents/notes/proposed/process/2026-12-03-session-cleanup-cron.md
set -eu

SESSIONS_DIR="${DSH_SESSIONS_DIR:-$HOME/.dsh/sessions}"
MAX_AGE_DAYS="${DSH_SESSION_MAX_AGE_DAYS:-30}"
KEEP_COUNT="${DSH_SESSION_KEEP_COUNT:-50}"
DRY_RUN=0

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    *) echo "未知参数: $arg" >&2; exit 2 ;;
  esac
done

if [ ! -d "$SESSIONS_DIR" ]; then
  echo "session 目录不存在，跳过: $SESSIONS_DIR"
  exit 0
fi

cd "$SESSIONS_DIR"

# 1. 时间维度：超过 N 天未修改的文件。
OLD_FILES=$(find . -type f \( -name '*.jsonl' -o -name '*.jsonl.zst' \) -mtime "+$MAX_AGE_DAYS" 2>/dev/null || true)

# 2. 数量维度：全部文件按修改时间升序，取前 (总数 - KEEP_COUNT) 个。
ALL_COUNT=$(find . -type f \( -name '*.jsonl' -o -name '*.jsonl.zst' \) 2>/dev/null | wc -l | tr -d ' ')
EXCESS_FILES=""
if [ "$ALL_COUNT" -gt "$KEEP_COUNT" ]; then
  EXCESS=$((ALL_COUNT - KEEP_COUNT))
  EXCESS_FILES=$(find . -type f \( -name '*.jsonl' -o -name '*.jsonl.zst' \) -printf '%T@ %p\n' 2>/dev/null \
    | sort -n | head -n "$EXCESS" | cut -d' ' -f2- || true)
fi

# 合并去重。
TO_DELETE=$(printf '%s\n%s\n' "$OLD_FILES" "$EXCESS_FILES" | sed '/^$/d' | sort -u || true)

if [ -z "$TO_DELETE" ]; then
  echo "没有需要删除的 session 文件"
  exit 0
fi

COUNT=$(printf '%s\n' "$TO_DELETE" | wc -l | tr -d ' ')
if [ "$DRY_RUN" -eq 1 ]; then
  echo "将删除 $COUNT 个 session 文件："
  printf '%s\n' "$TO_DELETE"
  exit 0
fi

echo "删除 $COUNT 个 session 文件："
printf '%s\n' "$TO_DELETE" | while IFS= read -r f; do
  echo "  $f"
  rm -f -- "$f"
done

# 清理空目录。
find . -type d -empty -delete 2>/dev/null || true
echo "完成"
