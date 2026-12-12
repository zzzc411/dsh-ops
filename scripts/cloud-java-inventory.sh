#!/bin/sh
# 采集所有 buildcloud / 基座 Java 服务的 JVM 参数与实际占用。
#
# 输出每个服务的：堆上限、堆初始、元空间、直接内存、RSS、GC 类型。
# 判断依据是 /proc/<pid>/cmdline（真实生效值），不是启动脚本里的变量。
set -eu

echo "SERVICE|XMX|XMS|META|DIRECT|GC|RSS_MB|PID"
for pid in $(ps -eo pid,comm | awk '$2=="java"{print $1}'); do
  cmd=$(tr '\0' '\n' < "/proc/$pid/cmdline" 2>/dev/null || true)
  [ -z "$cmd" ] && continue

  jar=$(printf '%s' "$cmd" | grep -oE '[A-Za-z0-9_.-]+\.jar' | head -1)
  if [ -z "$jar" ]; then
    jar=$(printf '%s' "$cmd" | grep -oE 'org\.apache\.seata[^ ]*|nacos[^ ]*' | head -1)
  fi
  [ -z "$jar" ] && jar="pid-$pid"

  xmx=$(printf '%s' "$cmd" | grep -oE '^-Xmx[0-9]+[mMgG]' | tail -1 | sed 's/-Xmx//')
  xms=$(printf '%s' "$cmd" | grep -oE '^-Xms[0-9]+[mMgG]' | tail -1 | sed 's/-Xms//')
  meta=$(printf '%s' "$cmd" | grep -oE 'MaxMetaspaceSize=[0-9]+[mMgG]' | tail -1 | sed 's/.*=//')
  direct=$(printf '%s' "$cmd" | grep -oE 'MaxDirectMemorySize=[0-9]+[mMgG]' | tail -1 | sed 's/.*=//')
  gc=$(printf '%s' "$cmd" | grep -oE 'Use[A-Za-z0-9]+GC' | head -1)
  rss=$(awk '/VmRSS/{print int($2/1024)}' "/proc/$pid/status" 2>/dev/null || echo 0)

  printf '%s|%s|%s|%s|%s|%s|%s|%s\n' \
    "$jar" "${xmx:-none}" "${xms:-none}" "${meta:-default}" "${direct:-default}" "${gc:-none}" "$rss" "$pid"
done
