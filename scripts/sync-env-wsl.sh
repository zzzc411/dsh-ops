#!/bin/sh
# 把宿主仓库的 .env 复制到 WSL 里插件与 DSH 需要的位置。
#
# 为什么单独一个脚本：.env 永远不进 git，所以部署链路上必须有一处显式拷贝。
# 这里用 `install -m 600` 保证权限只有属主可读。
#
# 用法：sh scripts/sync-env-wsl.sh
set -eu

SRC="${DSH_OPS_ENV_SRC:-/mnt/d/Users/ASUS/Desktop/DSH/dsh-ops/.env}"
PLUGIN_DEST="${DSH_OPS_DEST:-/root/plugins/ops-sentinel}"
DSH_HOME="${DSH_HOME:-$HOME/.dsh}"

echo "== 源文件 =="
if [ ! -f "$SRC" ]; then
  echo "找不到 $SRC；先从 .env.example 复制一份并填入真实值" >&2
  exit 1
fi
echo "$SRC"

echo "== 复制到插件目录 =="
if [ -d "$PLUGIN_DEST" ]; then
  install -m 600 "$SRC" "$PLUGIN_DEST/.env"
  echo "$PLUGIN_DEST/.env"
else
  echo "插件目录不存在，先跑 deploy-to-wsl.sh" >&2
fi

echo "== 复制到 DSH home =="
# headless profile 的凭据查找顺序是：启动环境 → <cwd>/.env → $DSH_HOME/.env。
# 放一份在 DSH home 下，让任何 profile 都能取到。
install -m 600 "$SRC" "$DSH_HOME/.env"
echo "$DSH_HOME/.env"

echo
echo "完成。验证（不打印密钥本身）："
echo "  grep -c '^DEEPSEEK_API_KEY=sk-' $DSH_HOME/.env"
