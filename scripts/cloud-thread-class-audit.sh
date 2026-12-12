#!/bin/sh
# 采集线程与类加载的分布，用于定位堆外开销的来源。
#
# 重点回答两个问题：
#   1. 哪个服务线程最多，这些线程属于哪个线程池
#   2. 哪个服务类加载最多（元空间压力）
set -u

echo "======== 线程数排名 ========"
for pid in $(ps -eo pid,comm | awk '$2=="java"{print $1}'); do
  cmd=$(tr '\0' '\n' < "/proc/$pid/cmdline" 2>/dev/null || true)
  jar=$(printf '%s' "$cmd" | grep -oE '[A-Za-z0-9_.-]+\.jar' | head -1)
  [ -z "$jar" ] && jar="pid-$pid"
  th=$(awk '/Threads/{print $2}' "/proc/$pid/status" 2>/dev/null || echo 0)
  printf '%s %s %s\n' "$th" "$pid" "$jar"
done | sort -rn | head -8 | while read -r th pid jar; do
  printf '  %-46s %4s 线程\n' "$jar" "$th"
done

echo
echo "======== 线程最多的那个服务的线程名前缀分布 ========"
TOP=$(for pid in $(ps -eo pid,comm | awk '$2=="java"{print $1}'); do
  th=$(awk '/Threads/{print $2}' "/proc/$pid/status" 2>/dev/null || echo 0)
  echo "$th $pid"
done | sort -rn | head -1 | awk '{print $2}')

cmd=$(tr '\0' '\n' < "/proc/$TOP/cmdline" 2>/dev/null || true)
jar=$(printf '%s' "$cmd" | grep -oE '[A-Za-z0-9_.-]+\.jar' | head -1)
echo "  服务：${jar:-pid-$TOP}（pid=$TOP）"
for t in /proc/$TOP/task/*; do
  cat "$t/comm" 2>/dev/null
done | sed 's/[-_][0-9]*$//' | sort | uniq -c | sort -rn | head -12 | \
  awk '{printf "    %-32s %s\n", $2, $1}'

echo
echo "======== 类加载数排名 ========"
java_bin=$(command -v java || true)
jcmd_bin=""
[ -n "$java_bin" ] && jcmd_bin="$(dirname "$java_bin")/jcmd"

if [ -n "$jcmd_bin" ]; then
  for pid in $(ps -eo pid,comm | awk '$2=="java"{print $1}'); do
    cmd=$(tr '\0' '\n' < "/proc/$pid/cmdline" 2>/dev/null || true)
    jar=$(printf '%s' "$cmd" | grep -oE '[A-Za-z0-9_.-]+\.jar' | head -1)
    [ -z "$jar" ] && continue
    cls=$("$jcmd_bin" "$pid" PerfCounter.print 2>/dev/null | grep '^java.cls.loadedClasses=' | cut -d= -f2)
    meta=$("$jcmd_bin" "$pid" PerfCounter.print 2>/dev/null | grep '^sun.gc.metaspace.used=' | cut -d= -f2)
    [ -z "$cls" ] && continue
    meta_mb=$(( ${meta:-0} / 1024 / 1024 ))
    printf '%s %s %s\n' "$cls" "$meta_mb" "$jar"
  done | sort -rn | head -8 | while read -r cls meta jar; do
    printf '  %-46s %6s 类  %4s MB 元空间\n' "$jar" "$cls" "$meta"
  done
fi
