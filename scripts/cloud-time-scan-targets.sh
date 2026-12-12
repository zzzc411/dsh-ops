#!/bin/sh
# 逐个测插件五个扫描目标的 du 耗时，定位 16 秒的来源。
set -u

for d in /var/log /var/lib /var/cache /tmp /home; do
  [ -d "$d" ] || continue
  s=$(date +%s%N)
  du -ahx "$d" 2>/dev/null | sort -rh | head -10 > /dev/null
  e=$(date +%s%N)
  printf '%-12s %6d ms\n' "$d" $(( (e - s) / 1000000 ))
done

echo
echo "== /home 下的大目录 =="
du -sh /home/* 2>/dev/null | sort -rh | head -5
