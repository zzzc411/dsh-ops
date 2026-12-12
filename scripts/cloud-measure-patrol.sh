#!/bin/sh
# 测量云端巡检的真实耗时与 token 消耗。
#
# 用 headless 跑一次单模块巡检，记录墙钟时间。
# 目的：给出可引用的效率数字，而不是估算。
set -u

echo "== 环境 =="
echo "  开始时间：$(date -Iseconds)"
free -m | sed -n '2p'
echo

echo "== 跑一次 system 模块巡检（headless）=="
START=$(date +%s)

cd "$HOME/buildcloud"
timeout 300 dsh --profile headless \
  "调用 ops_inspect_disk 和 ops_inspect_process，各一次，然后用一句话总结磁盘和内存是否正常。" \
  > /tmp/patrol-run.log 2>&1
CODE=$?

END=$(date +%s)
echo "  退出码：$CODE"
echo "  墙钟耗时：$((END - START)) 秒"
echo

echo "== 输出尾部 =="
tail -20 /tmp/patrol-run.log
