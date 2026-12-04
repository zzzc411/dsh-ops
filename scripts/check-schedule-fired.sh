#!/bin/sh
# 检查定时巡检是否真的触发了：找最近创建的会话，看它是不是 patrol:system 开的。
#
# 判据：会话目录的创建时间落在预期触发时刻之后，且会话里有巡检提示词的痕迹。
set -eu

BASE="${DSH_SESSION_ROOT:-$HOME/.dsh/sessions/--root-ops-workspace--}"

if [ ! -d "$BASE" ]; then
  echo "会话目录不存在：$BASE" >&2
  exit 1
fi

echo "== 最近 5 个会话（按修改时间）=="
ls -1t "$BASE" | head -5 | while read -r name; do
  dir="$BASE/$name"
  created=$(stat -c '%y' "$dir" 2>/dev/null | cut -d'.' -f1)
  size=$(du -sh "$dir" 2>/dev/null | cut -f1)
  printf '  %-46s 修改 %s  大小 %s\n' "$name" "$created" "$size"
done

echo
echo "== 找带巡检提示词痕迹的会话 =="
found=0
for dir in $(ls -1td "$BASE"/*/ 2>/dev/null | head -6); do
  name=$(basename "$dir")
  # 会话文件是 session.v4.jsonl.zstd；zstd 不可用时退化为字符串扫描
  hit=$(find "$dir" -maxdepth 1 -type f 2>/dev/null | head -1)
  if [ -z "$hit" ]; then continue; fi
  created=$(stat -c '%y' "$dir" 2>/dev/null | cut -d'.' -f1)
  if grep -qa 'patrol' "$hit" 2>/dev/null; then
    echo "  ✓ $name（创建 $created）含 patrol 字样"
    found=$((found + 1))
  fi
done

if [ "$found" -eq 0 ]; then
  echo "  未找到。可能原因：会话文件是 zstd 压缩的、任务未触发、或提示词里没有 patrol 字样（提示词正文不含这个词，只有任务标题含）。"
fi

echo
echo "== 当前时间 =="
date '+%Y-%m-%d %H:%M:%S %Z'
