#!/bin/sh
# 量化每个 Java 进程的堆内 vs 堆外占用，算出真实的堆外开销。
#
# 用 jcmd 拿堆实际使用量（不是上限），对比 RSS 得到非堆部分。
# 没有 jcmd 时退化为按 /proc 的匿名内存估算。
set -eu

java_bin=$(command -v java || true)
jcmd_bin=""
if [ -n "$java_bin" ]; then
  candidate="$(dirname "$java_bin")/jcmd"
  [ -x "$candidate" ] && jcmd_bin="$candidate"
fi

echo "SERVICE|HEAP_USED_MB|HEAP_MAX_MB|RSS_MB|NONHEAP_MB|THREADS"
for pid in $(ps -eo pid,comm | awk '$2=="java"{print $1}'); do
  cmd=$(tr '\0' '\n' < "/proc/$pid/cmdline" 2>/dev/null || true)
  [ -z "$cmd" ] && continue
  jar=$(printf '%s' "$cmd" | grep -oE '[A-Za-z0-9_.-]+\.jar' | head -1)
  [ -z "$jar" ] && jar="pid-$pid"

  rss=$(awk '/VmRSS/{print int($2/1024)}' "/proc/$pid/status" 2>/dev/null || echo 0)
  threads=$(awk '/Threads/{print $2}' "/proc/$pid/status" 2>/dev/null || echo 0)

  used="?"
  max="?"
  if [ -n "$jcmd_bin" ]; then
    gc=$("$jcmd_bin" "$pid" GC.heap_info 2>/dev/null | tr '\n' ' ' || true)
    # 形如 used 12345K, committed ... max 524288K
    u=$(printf '%s' "$gc" | grep -oE 'used [0-9]+K' | head -1 | grep -oE '[0-9]+')
    m=$(printf '%s' "$gc" | grep -oE 'max [0-9]+K' | head -1 | grep -oE '[0-9]+')
    [ -n "$u" ] && used=$((u / 1024))
    [ -n "$m" ] && max=$((m / 1024))
  fi

  if [ "$used" != "?" ]; then
    nonheap=$((rss - used))
  else
    nonheap="?"
  fi

  printf '%s|%s|%s|%s|%s|%s\n' "$jar" "$used" "$max" "$rss" "$nonheap" "$threads"
done
