#!/bin/sh
# 批准第三方插件的构建脚本。
#
# 背景：pnpm 10 起默认拒绝执行依赖的 postinstall。dsh-codebuddy-cli 依赖
# @earendil-works/pi-ai → @google/genai → protobufjs，后者的 postinstall
# 只生成 protobuf 的静态代码，不做网络或系统修改。
#
# **pnpm 12 的正确做法是把包名传给 approve-builds，不是改配置文件。**
# 试过但无效的两种写法（会得到 ERR_PNPM_IGNORED_BUILDS 或 no longer read 警告）：
#   - pnpm-workspace.yaml 的 onlyBuiltDependencies
#   - package.json 的 pnpm.onlyBuiltDependencies
# approve-builds 把批准记录写进 pnpm 自己的位置，之后 install 不再拦截。
#
# 只批准这一个包，不用 --all。
set -eu

PROFILE_DIR="${DSH_OPS_PROFILE_DIR:-$HOME/.dsh/profiles/ops-web}"
cd "$PROFILE_DIR"

echo "== 批准 protobufjs 的构建脚本 =="
corepack pnpm approve-builds protobufjs 2>&1 | tail -6

echo
echo "== 重装并验证 =="
corepack pnpm install --config.confirmModulesPurge=false 2>&1 | tail -6

echo
if [ -d node_modules/protobufjs ]; then
  node -e "require('protobufjs'); console.log('✓ protobufjs 可加载')"
else
  echo "! protobufjs 未安装" >&2
  exit 1
fi
