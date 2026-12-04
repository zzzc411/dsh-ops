#!/bin/sh
# 给 probe 插件链接 DSH 包。
#
# 为什么需要：插件从自己的目录位置解析 `@deepseek-ai/*`。ops-sentinel 能工作是因为
# profile 的 node_modules 有它们；probe 装在 /root/plugins 下，需要自己有一份。
set -eu

DSH_NM="${DSH_GLOBAL_ROOT:-/usr/lib/node_modules/@deepseek-ai/dsh}/node_modules/@deepseek-ai"
TARGET=/root/plugins/restrict-probe/node_modules/@deepseek-ai

mkdir -p "$TARGET"

for pkg in dsh-tools dsh-agent dsh-session cordis; do
  if [ -d "$DSH_NM/$pkg" ]; then
    ln -sfn "$DSH_NM/$pkg" "$TARGET/$pkg"
    echo "linked $pkg"
  else
    echo "missing $pkg"
  fi
done

ls -la "$TARGET"
