#!/bin/sh
# 定位 ops_inspect_disk 为何耗时 16 秒（WSL 里只要 1.7 秒）。
#
# 假设：磁盘扫描在 /var/log 下有 134MB、journal 文件多，
# 或者 find/du 扫到了容器挂载点。
set -u

echo "== 直接测各步骤耗时 =="

echo "-- df -h --"
time df -h 2>&1 | tail -3

echo
echo "-- df -i (inode) --"
time df -i 2>&1 | tail -3

echo
echo "-- du /var/log (插件扫的大文件目录) --"
time du -sh /var/log 2>/dev/null

echo
echo "-- 找最大文件（插件用 find）--"
time find /var/log -type f -size +1M 2>/dev/null | head -3

echo
echo "== 挂载点数量（find 可能跨越它们）=="
df -h 2>/dev/null | wc -l

echo
echo "== /proc 扫描耗时（插件默认包含 /proc）=="
time ls /proc > /dev/null 2>&1
