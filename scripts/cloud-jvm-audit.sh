#!/bin/sh
# 云端 JVM 内存审计：找出容器内堆上限超过 cgroup 限额的情况。
#
# 只读。判断依据是**容器内进程的实际命令行**（/proc/1/cmdline），
# 不是外层包装脚本的参数——后者只是镜像默认值，会误报
# （RocketMQ 的 JAVA_OPT_EXT、Seata 的 JVM_XMX 都通过启动脚本拼接，
#  外层看到的 -Xmx 不是最终生效值）。
#
# 用法：ssh <host> 'sh -s' < scripts/cloud-jvm-audit.sh
set -eu

echo "======== 容器：限额 vs 实际占用 vs 生效堆 ========"
for c in $(docker ps --format '{{.Names}}'); do
  limit=$(docker inspect "$c" --format '{{.HostConfig.Memory}}' 2>/dev/null || echo 0)
  if [ "$limit" = "0" ]; then
    limit_txt="无限"
    limit_mb=0
  else
    limit_mb=$((limit / 1024 / 1024))
    limit_txt="${limit_mb}MB"
  fi
  usage=$(docker stats --no-stream --format '{{.MemUsage}}' "$c" 2>/dev/null | head -1)
  xmx=$(docker exec "$c" sh -c 'tr "\0" "\n" < /proc/1/cmdline 2>/dev/null | grep -E "^-Xmx"' 2>/dev/null | tail -1 || true)
  printf '  %-16s 限额=%-8s 用量=%-22s %s\n' "$c" "$limit_txt" "${usage:-—}" "${xmx:-—}"
done

echo
echo "======== 超限检查 ========"
echo "  堆上限 ≥ 容器限额会被 cgroup OOM kill："
found=0
for c in $(docker ps --format '{{.Names}}'); do
  limit=$(docker inspect "$c" --format '{{.HostConfig.Memory}}' 2>/dev/null || echo 0)
  [ "$limit" = "0" ] && continue
  limit_mb=$((limit / 1024 / 1024))
  xmx=$(docker exec "$c" sh -c 'tr "\0" "\n" < /proc/1/cmdline 2>/dev/null | grep -E "^-Xmx"' 2>/dev/null | tail -1 || true)
  [ -z "$xmx" ] && continue
  num=$(printf '%s' "$xmx" | grep -oE '[0-9]+')
  case "$xmx" in
    *g|*G) num=$((num * 1024)) ;;
  esac
  if [ "$num" -ge "$limit_mb" ]; then
    printf '    ✗ %-16s %s ≥ 限额 %sMB\n' "$c" "$xmx" "$limit_mb"
    found=$((found + 1))
  fi
done
[ "$found" -eq 0 ] && echo "    （未发现）"

echo
echo "======== 内存与换页 ========"
free -m | sed -n '2,3p'
echo
echo "  si/so 非零表示正在换页："
vmstat 1 3 2>/dev/null | tail -2 || echo "  vmstat 不可用"
