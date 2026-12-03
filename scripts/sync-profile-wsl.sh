#!/bin/sh
# 把 profile 模板推送到 WSL 的 profile 目录，并安装依赖。
#
# 与 deploy-to-wsl.sh 的分工：
#   deploy-to-wsl.sh  负责插件包本身（复制 + 链接 DSH 包 + 校验 manifest）
#   本脚本           负责 profile 的声明与第三方插件依赖
#
# 为什么不用 `dsh plugin add`：它把参数转发给 pnpm，在非交互环境里会卡在
# 依赖解析的提示上。直接写 profile 文件再 pnpm install 更可控。
#
# 用法：sh scripts/sync-profile-wsl.sh
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PROFILE_NAME="${DSH_OPS_PROFILE:-ops-web}"
PROFILE_DIR="$HOME/.dsh/profiles/$PROFILE_NAME"

echo "== 1. 备份现有 profile =="
if [ -f "$PROFILE_DIR/package.json" ]; then
  cp "$PROFILE_DIR/package.json" "$PROFILE_DIR/package.json.bak"
  echo "已备份 package.json.bak"
fi

echo "== 2. 写入模板 =="
mkdir -p "$PROFILE_DIR"
cp "$ROOT/scripts/profile-template/package.json" "$PROFILE_DIR/package.json"
cp "$ROOT/scripts/profile-template/cordis.patch.yml" "$PROFILE_DIR/cordis.patch.yml"
echo "已写入 $PROFILE_DIR"

echo "== 3. 安装第三方插件依赖 =="
cd "$PROFILE_DIR"
# --config.confirmModulesPurge=false 避免 pnpm 在非交互环境下等待确认。
corepack pnpm install --config.confirmModulesPurge=false 2>&1 | tail -12

echo
echo "== 4. 已安装的包 =="
ls node_modules 2>/dev/null | head -20

echo
echo "完成。下一步跑 deploy-to-wsl.sh 同步插件包，再跑 start-web-wsl.sh。"
