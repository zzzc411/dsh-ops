#!/bin/sh
# 看最新会话里是不是巡检任务开的：读它的提示词痕迹。
#
# 会话文件是 session.v4.jsonl.zstd，容器里没有 zstd 命令，所以用 Node 的
# zlib 解压，或者退化为二进制字符串扫描。
set -eu

BASE="${1:-$HOME/.dsh/sessions/--root-ops-workspace--}"
LATEST=$(ls -1t "$BASE" | head -1)
DIR="$BASE/$LATEST"

echo "最新会话：$LATEST"
echo "创建时间：$(stat -c '%y' "$DIR" | cut -d'.' -f1)"
echo "目录内容："
ls -la "$DIR" | head -6

echo
echo "== 文件里的关键痕迹 =="
for f in "$DIR"/*; do
  [ -f "$f" ] || continue
  echo "--- $(basename "$f") ---"
  if grep -qa 'patrol' "$f" 2>/dev/null; then
    echo "  含 patrol 字样"
  fi
  if grep -qa 'ops_recall' "$f" 2>/dev/null; then
    echo "  含 ops_recall（巡检提示词）"
  fi
  if grep -qa '执行一次定时巡检' "$f" 2>/dev/null; then
    echo "  含「执行一次定时巡检」（确认是定时任务开的会话）"
  fi
done
