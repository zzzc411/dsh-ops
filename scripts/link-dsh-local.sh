#!/bin/sh
# 把全局安装的 DSH 包链接进 dsh-ops 的 node_modules，供本地类型检查与测试使用。
#
# 这个脚本只用于 WSL 本地开发（DSH 以全局包形式安装的场景）。
# 云端部署时 dsh-ops 的 peerDependencies 由 DSH 运行时提供，不需要跑它。
set -eu

DSH_ROOT="${DSH_GLOBAL_ROOT:-/usr/lib/node_modules/@deepseek-ai/dsh}"
WORKDIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$WORKDIR"

if [ ! -d "$DSH_ROOT/node_modules/@deepseek-ai" ]; then
  echo "找不到 DSH 的全局安装：$DSH_ROOT" >&2
  echo "请先执行：npm install -g @deepseek-ai/dsh@0.2.3-alpha.2" >&2
  exit 1
fi

mkdir -p node_modules/@deepseek-ai

for pkg in dsh-tools dsh-shell dsh-fs dsh-llm dsh-util-values dsh-brand; do
  src="$DSH_ROOT/node_modules/@deepseek-ai/$pkg"
  if [ -d "$src" ]; then
    ln -sfn "$src" "node_modules/@deepseek-ai/$pkg"
    echo "linked $pkg"
  else
    echo "skip $pkg (not installed)"
  fi
done

for pkg in cordis schemastery; do
  src="$DSH_ROOT/node_modules/@deepseek-ai/$pkg"
  if [ -d "$src" ]; then
    ln -sfn "$src" "node_modules/@deepseek-ai/$pkg"
    echo "linked $pkg"
  elif [ -d "$DSH_ROOT/node_modules/$pkg" ]; then
    ln -sfn "$DSH_ROOT/node_modules/$pkg" "node_modules/$pkg"
    echo "linked top-level $pkg"
  else
    echo "skip $pkg (not installed)"
  fi
done

echo "done"
