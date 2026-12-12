#!/bin/sh
# 采集部署画像所需的服务器事实，输出 key=value。
#
# 由 ssh 在云端执行，stdout 直接喂给 scripts/make-cloud-profile.mjs。
# **不输出主机名、IP、用户名、密码**——只输出规格与组件版本。
set -eu

OS=$(. /etc/os-release 2>/dev/null && printf '%s' "$PRETTY_NAME" || echo 'unknown')
CPU=$(nproc 2>/dev/null || echo 0)
MEM_TOTAL_MB=$(free -m | awk '/^Mem:/{print $2}')
MEM_AVAILABLE_MB=$(free -m | awk '/^Mem:/{print $7}')
SWAP_TOTAL_MB=$(free -m | awk '/^Swap:/{print $2}')
SWAP_USED_MB=$(free -m | awk '/^Swap:/{print $3}')
DISK_TOTAL=$(df -h / | awk 'NR==2{print $2}')
DISK_AVAIL=$(df -h / | awk 'NR==2{print $4}')
NODE=$(command -v node >/dev/null 2>&1 && node -v || echo '')
JAVA=$(java -version 2>&1 | head -1 | sed 's/.*"\([0-9.]*\)".*/\1/' || echo '')
NGINX=$(nginx -v 2>&1 | sed 's|nginx version: nginx/||' || echo '')
CONTAINERS=$(docker ps -q 2>/dev/null | wc -l || echo 0)
JAVA_PROCS=$(ps -eo comm | grep -c '^java$' || true)
BUILDCLOUD_SIZE=$(du -sh ~/buildcloud 2>/dev/null | cut -f1 || echo '')

cat <<EOF
OS=$OS
CPU=$CPU
MEM_TOTAL_MB=$MEM_TOTAL_MB
MEM_AVAILABLE_MB=$MEM_AVAILABLE_MB
SWAP_TOTAL_MB=$SWAP_TOTAL_MB
SWAP_USED_MB=$SWAP_USED_MB
DISK_TOTAL=$DISK_TOTAL
DISK_AVAIL=$DISK_AVAIL
NODE=$NODE
JAVA=$JAVA
NGINX=$NGINX
CONTAINERS=$CONTAINERS
JAVA_PROCS=$JAVA_PROCS
BUILDCLOUD_SIZE=$BUILDCLOUD_SIZE
EOF
