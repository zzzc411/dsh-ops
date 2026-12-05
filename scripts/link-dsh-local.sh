#!/bin/sh
# 把全局安装的 DSH 子包链接进本仓库的 node_modules，供类型检查与测试使用。
#
# 为什么需要：本包的 `src/` 从 `@deepseek-ai/dsh-tools` 等包导入类型，而这些
# 包在 **DSH 的 npm 发布里是内部依赖**——npm 上单独发布的 `@deepseek-ai/dsh-tools`
# 是另一条发布线（0.0.1-rc.x），版本与 DSH 0.2.3-alpha.2 内部打进去的
# （0.2.3-alpha.2）不一致。从全局安装借类型才能保证与运行时同一个版本。
#
# 这个脚本对开发与部署都适用：它自己找 DSH 的安装位置。
#
# 用法：sh scripts/link-dsh-local.sh
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "== 定位全局 DSH =="
# 依次尝试：显式指定 → npm root -g → 常见前缀。
DSH_ROOT="${DSH_GLOBAL_ROOT:-}"
if [ -z "$DSH_ROOT" ]; then
  GLOBAL_NM=$(npm root -g 2>/dev/null || true)
  if [ -n "$GLOBAL_NM" ] && [ -d "$GLOBAL_NM/@deepseek-ai/dsh" ]; then
    DSH_ROOT="$GLOBAL_NM/@deepseek-ai/dsh"
  fi
fi
if [ -z "$DSH_ROOT" ] || [ ! -d "$DSH_ROOT" ]; then
  for candidate in \
    /usr/lib/node_modules/@deepseek-ai/dsh \
    /usr/local/lib/node_modules/@deepseek-ai/dsh \
    "$HOME/.npm-global/lib/node_modules/@deepseek-ai/dsh"
  do
    if [ -d "$candidate" ]; then DSH_ROOT="$candidate"; break; fi
  done
fi

if [ -z "$DSH_ROOT" ] || [ ! -d "$DSH_ROOT/node_modules/@deepseek-ai" ]; then
  echo "✗ 找不到全局 DSH 安装。先跑：npm install -g @deepseek-ai/dsh@0.2.3-alpha.2" >&2
  exit 1
fi
echo "找到：$DSH_ROOT"

DSH_NM="$DSH_ROOT/node_modules/@deepseek-ai"
mkdir -p node_modules/@deepseek-ai

echo
echo "== 建立链接 =="
for pkg in dsh-tools dsh-shell dsh-fs dsh-llm dsh-util-values dsh-brand dsh-schedule dsh-tool-schedule dsh-config-editor cordis schemastery; do
  src="$DSH_NM/$pkg"
  if [ -d "$src" ]; then
    ln -sfn "$src" "node_modules/@deepseek-ai/$pkg"
    version=$(node -e "process.stdout.write(require('$src/package.json').version)" 2>/dev/null || echo '?')
    printf '  %-18s %s\n' "$pkg" "$version"
  else
    printf '  %-18s (缺失，跳过)\n' "$pkg"
  fi
done

echo
echo "✓ 链接完成。现在可以 pnpm run typecheck / pnpm run build"
