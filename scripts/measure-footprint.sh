#!/bin/sh
# 量 DSH 的真实内存占用，用于评估云服务器的容量。
#
# 只读：不改任何东西。
set -eu

echo "== 主机内存 =="
free -h
echo

echo "== 磁盘 =="
df -h / /var 2>/dev/null | head -3
echo

echo "== DSH 进程 RSS（按内存降序，前 5）=="
ps aux --sort=-%mem | head -1
ps aux --sort=-%mem | grep -E '[d]sh --profile|[n]ode .*dsh' | head -5
echo

echo "== DSH 主进程的详细内存 =="
PID=$(pgrep -f 'dsh --profile ops-web' | head -1 || true)
if [ -n "$PID" ]; then
  echo "pid=$PID"
  grep -E 'VmRSS|VmPeak|VmSwap' /proc/$PID/status 2>/dev/null || true
  echo "线程数：$(ls /proc/$PID/task 2>/dev/null | wc -l)"
  echo "子进程：$(pgrep -P "$PID" 2>/dev/null | wc -l)"
else
  echo "DSH 未运行"
fi
echo

echo "== 整个 dsh 进程树的内存合计 =="
ps -eo pid,ppid,rss,comm | awk 'NR==1 || /dsh|node/' | head -10
TOTAL=$(ps -eo rss,comm | awk '/dsh|node/ {s+=$1} END {print int(s/1024)}')
echo "合计 RSS：约 ${TOTAL} MB"
echo

echo "== 工作区体积 =="
du -sh /var/dsh-ops 2>/dev/null || echo "工作区不存在"
du -sh /root/.dsh 2>/dev/null || echo "DSH home 不存在"
