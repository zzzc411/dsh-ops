#!/bin/sh
# 把 ops-sentinel 装进一个 DSH profile，并验证它真的被加载。
#
# 不用 `dsh plugin add`，因为它把参数转发给 pnpm，在非交互环境里会卡在
# 依赖解析的提示上。这里直接写 profile 的两个文件，过程可审计、可重复。
#
# 用法：sh scripts/deploy-to-wsl.sh
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/packages/ops/ops-sentinel"
PLUGIN_DEST="${DSH_OPS_DEST:-/root/plugins/ops-sentinel}"
PROFILE_NAME="${DSH_OPS_PROFILE:-ops-web}"
PROFILE_DIR="$HOME/.dsh/profiles/$PROFILE_NAME"
PKG_NAME="@zzzc411/ops-sentinel"

echo "== 1. 前置检查 =="
command -v dsh >/dev/null 2>&1 || { echo "dsh 未安装" >&2; exit 1; }
[ -f "$SRC/lib/index.js" ] || { echo "缺少构建产物，先跑：npx tsc -p tsconfig.build.json" >&2; exit 1; }
echo "dsh       = $(command -v dsh)"
echo "plugin    = $SRC"
echo "profile   = $PROFILE_DIR"

echo "== 2. 复制包到 Linux 文件系统 =="
mkdir -p "$(dirname "$PLUGIN_DEST")"
rm -rf "$PLUGIN_DEST"
cp -r "$SRC" "$PLUGIN_DEST"
echo "已复制到 $PLUGIN_DEST"

echo "== 3. 校验 manifest =="
node -e "
const p = require('$PLUGIN_DEST/package.json');
if (!p.dsh || !p.dsh.bundle) { console.error('缺少 dsh.bundle，DSH 不会激活这个包'); process.exit(1); }
if (!p.engines || !p.engines.dsh) { console.error('缺少 engines.dsh 版本门禁'); process.exit(1); }
console.log('name=' + p.name + ' main=' + p.main + ' engines.dsh=' + p.engines.dsh);
"

echo "== 4. 写 profile =="
mkdir -p "$PROFILE_DIR"
cp "$ROOT/scripts/profile-template/package.json" "$PROFILE_DIR/package.json"
cp "$ROOT/scripts/profile-template/cordis.patch.yml" "$PROFILE_DIR/cordis.patch.yml"
# 把模板里的 link 路径换成实际复制位置。
sed -i "s|link:/root/plugins/ops-sentinel|link:$PLUGIN_DEST|g" "$PROFILE_DIR/package.json"
echo "已写入 $PROFILE_DIR/{package.json,cordis.patch.yml}"

echo "== 5. 建立链接（不跑 pnpm，避免交互卡住）=="
PROFILE_NM="$PROFILE_DIR/node_modules"
mkdir -p "$PROFILE_NM/@zzzc411"
ln -sfn "$PLUGIN_DEST" "$PROFILE_NM/$PKG_NAME"
echo "已链接 $PROFILE_NM/$PKG_NAME -> $PLUGIN_DEST"

# 插件 import 的 DSH 包必须能从**插件自身所在目录**向上解析到。
# ESM 解析从导入方文件位置开始找 node_modules，不是从 profile 找，
# 所以链接必须建在插件目录里。
echo "== 5b. 链接 DSH 包到插件目录 =="
DSH_NM="$(npm root -g)/@deepseek-ai/dsh/node_modules"
PLUGIN_NM="$PLUGIN_DEST/node_modules"
mkdir -p "$PLUGIN_NM/@deepseek-ai"
for pkg in dsh-tools dsh-shell dsh-fs dsh-llm dsh-util-values dsh-brand cordis schemastery; do
  src="$DSH_NM/@deepseek-ai/$pkg"
  if [ -d "$src" ]; then
    ln -sfn "$src" "$PLUGIN_NM/@deepseek-ai/$pkg"
  elif [ -d "$DSH_NM/$pkg" ]; then
    ln -sfn "$DSH_NM/$pkg" "$PLUGIN_NM/@deepseek-ai/$pkg"
  else
    echo "  跳过 $pkg（未安装）"
  fi
done
echo "已链接 DSH 依赖到 $PLUGIN_NM"

echo "== 6. 校验插件能否被 import =="
node --input-type=module -e "
const mod = await import('$PROFILE_NM/$PKG_NAME/lib/index.js');
const required = ['name', 'inject', 'Config', 'apply'];
const missing = required.filter(k => mod[k] === undefined);
if (missing.length > 0) { console.error('缺少导出：' + missing.join(', ')); process.exit(1); }
console.log('name   =', mod.name);
console.log('inject =', JSON.stringify(mod.inject));
console.log('Config =', typeof mod.Config);
console.log('apply  =', typeof mod.apply);
if (typeof mod.default !== 'undefined') { console.error('不应有 default export'); process.exit(1); }
"

echo "== 7. dump-config 验证层已加载 =="
if timeout 120 dsh --profile "$PROFILE_NAME" --dump-config 2>&1 | grep -q "$PKG_NAME"; then
  echo "✓ $PKG_NAME 已出现在 profile 配置里"
else
  echo "✗ $PKG_NAME 未出现在配置里" >&2
  timeout 120 dsh --profile "$PROFILE_NAME" --dump-config 2>&1 | tail -20 >&2 || true
  exit 1
fi

echo
echo "完成。启动：dsh --profile $PROFILE_NAME"
