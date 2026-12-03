#!/bin/sh
# 创建 dsh-ops 服务账号、目录树与权限。幂等，可重复执行。
#
# 用法：sudo ./setup.sh
# 设计理由：docs/scope-and-boundaries.md#security
set -eu

USER_NAME=dsh-ops
HOME_DIR=/var/dsh-ops

if [ "$(id -u)" -ne 0 ]; then
  echo "需要 root 权限执行" >&2
  exit 1
fi

echo "== 1. 创建服务账号 =="
if id "$USER_NAME" >/dev/null 2>&1; then
  echo "用户 $USER_NAME 已存在"
else
  # 系统账号，家目录设为 /var/dsh-ops，无登录 shell 之外的额外权限。
  useradd --system --create-home --home-dir "$HOME_DIR" --shell /bin/bash "$USER_NAME"
  echo "已创建用户 $USER_NAME"
fi

echo "== 2. 创建目录树 =="
for d in workspace/reports workspace/audit logs .secrets; do
  install -d -o "$USER_NAME" -g "$USER_NAME" -m 750 "$HOME_DIR/$d"
done
echo "目录已就绪：$HOME_DIR/{workspace/{reports,audit},logs,.secrets}"

echo "== 3. 授予日志读取权限 =="
# adm 组在 Debian/Ubuntu 上可读 /var/log 下的大部分日志。
if getent group adm >/dev/null 2>&1; then
  usermod -aG adm "$USER_NAME"
  echo "已将 $USER_NAME 加入 adm 组（可读 /var/log）"
else
  echo "警告：系统没有 adm 组，日志读取权限需手工配置" >&2
fi

echo "== 4. 校验最小权限 =="
if id -nG "$USER_NAME" | grep -qw sudo; then
  echo "错误：$USER_NAME 属于 sudo 组，请在部署前移除" >&2
  exit 1
fi
if id -nG "$USER_NAME" | grep -qw docker; then
  echo "错误：$USER_NAME 属于 docker 组（等价于 root），请在部署前移除" >&2
  exit 1
fi
echo "已确认：无 sudo、无 docker 权限"

echo "== 5. 检查日志目录可读性 =="
if sudo -u "$USER_NAME" test -r /var/log; then
  echo "已确认：$USER_NAME 可读 /var/log"
else
  echo "警告：$USER_NAME 无法读取 /var/log，检查目录权限" >&2
fi

echo
echo "完成。后续步骤见 deploy/README.md"
