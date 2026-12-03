#!/bin/sh
# 打印全局 DSH 安装里各子包的真实版本。
#
# 用途：干净安装时 tsc 需要这些包的类型。从 npm 装到的版本（0.0.1-rc.1 一类）
# 与 DSH 0.2.3-alpha.2 内部打进去的版本未必一致，直接引用全局安装更保真。
set -eu

DSH_NM="${DSH_GLOBAL_ROOT:-/usr/lib/node_modules/@deepseek-ai/dsh}/node_modules/@deepseek-ai"

if [ ! -d "$DSH_NM" ]; then
  echo "找不到全局 DSH：$DSH_NM" >&2
  exit 1
fi

for pkg in dsh-tools dsh-shell dsh-fs dsh-llm dsh-util-values dsh-brand cordis schemastery; do
  FILE="$DSH_NM/$pkg/package.json"
  if [ -f "$FILE" ]; then
    VERSION=$(node -e "process.stdout.write(require('$FILE').version)")
    printf '%-18s %s\n' "$pkg" "$VERSION"
  else
    printf '%-18s (缺失)\n' "$pkg"
  fi
done
