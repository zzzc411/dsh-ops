#!/bin/sh
# 在干净的 Linux 机器（含云服务器）上从 git 仓库安装 dsh-ops。
#
# 前提：
#   - Linux（Ubuntu 22.04+ 建议），root 或可 sudo
#   - 已安装 Node 24（engines >=24）
#   - 已安装 DSH（npm i -g @deepseek-ai/dsh）
#   - 能访问 github.com 与 npm registry
#
# 用法：
#   sh install.sh                    # 默认装到 /opt/dsh-ops，profile 名 ops-web
#   DSH_OPS_HOME=/srv/ops sh install.sh
#
# 设计要点：
#   1. **不手工建 node_modules 链接**。DSH 会从自己的运行时解析插件的 peer 依赖
#      （publish.md: "peers present in the running dsh's runtime resolution use
#      the installation's copy"），实测删掉链接后 8 个工具照常注册。
#   2. **不改宿主 DSH 安装**。插件装在自己的目录，profile 只声明 bundle 名。
#   3. 每步都可重入：重复执行只会更新，不会破坏已有数据。
set -eu

DSH_OPS_HOME="${DSH_OPS_HOME:-/opt/dsh-ops}"
PROFILE_NAME="${DSH_OPS_PROFILE:-ops-web}"
REPO_URL="${DSH_OPS_REPO:-https://github.com/zzzc411/dsh-ops.git}"
REPO_REF="${DSH_OPS_REF:-main}"
SERVICE_USER="${DSH_OPS_USER:-dsh-ops}"
RUN_AS_USER="${DSH_OPS_RUN_AS:-0}"

say() { printf '\n== %s ==\n' "$1"; }
fail() { printf '✗ %s\n' "$1" >&2; exit 1; }

# ---------------------------------------------------------------------------
say "1. 前置检查"
# ---------------------------------------------------------------------------
command -v node >/dev/null 2>&1 || fail "未安装 Node。需要 24 或更新：https://nodejs.org"
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$NODE_MAJOR" -ge 24 ] || fail "Node 版本过低：$(node -v)。DSH 要求 >=24"
echo "node   $(node -v)"

command -v dsh >/dev/null 2>&1 || fail "未安装 DSH。先跑：npm install -g @deepseek-ai/dsh@0.2.3-alpha.2"
echo "dsh    $(dsh --version 2>/dev/null | head -1)"

command -v git >/dev/null 2>&1 || fail "未安装 git"
command -v corepack >/dev/null 2>&1 || fail "未安装 corepack（随 Node 附带；或改用 npm i -g pnpm）"
echo "pnpm   $(corepack pnpm --version 2>/dev/null || echo '待启用')"

# ---------------------------------------------------------------------------
say "2. 获取代码"
# ---------------------------------------------------------------------------
if [ -d "$DSH_OPS_HOME/.git" ]; then
  echo "已存在，拉取更新"
  git -C "$DSH_OPS_HOME" fetch --quiet origin "$REPO_REF"
  git -C "$DSH_OPS_HOME" checkout --quiet "$REPO_REF"
  git -C "$DSH_OPS_HOME" reset --hard --quiet "origin/$REPO_REF"
else
  mkdir -p "$(dirname "$DSH_OPS_HOME")"
  git clone --quiet --branch "$REPO_REF" "$REPO_URL" "$DSH_OPS_HOME"
fi
echo "代码在 $DSH_OPS_HOME（$(git -C "$DSH_OPS_HOME" rev-parse --short HEAD)）"

# ---------------------------------------------------------------------------
say "3. 安装本仓库依赖"
# ---------------------------------------------------------------------------
cd "$DSH_OPS_HOME"
# vitest 依赖 esbuild，它的 postinstall 下载平台二进制。pnpm 默认拒绝执行，
# 不批准会让安装以 ERR_PNPM_IGNORED_BUILDS 结束。
corepack pnpm install --config.confirmModulesPurge=false 2>&1 | tail -6
corepack pnpm approve-builds esbuild >/dev/null 2>&1 || true
corepack pnpm install --config.confirmModulesPurge=false 2>&1 | tail -4

# ---------------------------------------------------------------------------
say "4. 链接 DSH 类型（构建前置）"
# ---------------------------------------------------------------------------
# 插件的 src 从 @deepseek-ai/* 导入类型。这些包在 npm 上是另一条发布线
# （0.0.1-rc.x），与 DSH 内部打进 0.2.3-alpha.2 的版本不一致；
# 从全局安装借类型才能与运行时对齐。
sh scripts/link-dsh-local.sh

# ---------------------------------------------------------------------------
say "5. 构建插件"
# ---------------------------------------------------------------------------
corepack pnpm run build 2>&1 | tail -5
[ -f packages/ops/ops-sentinel/lib/index.js ] || fail "构建失败：缺少 lib/index.js"
echo "✓ 构建产物存在"

# ---------------------------------------------------------------------------
say "6. 校验插件可被 import"
# ---------------------------------------------------------------------------
node --input-type=module -e "
const mod = await import('$DSH_OPS_HOME/packages/ops/ops-sentinel/lib/index.js');
const required = ['name', 'inject', 'Config', 'apply'];
const missing = required.filter((k) => mod[k] === undefined);
if (missing.length > 0) { console.error('缺少导出：' + missing.join(', ')); process.exit(1); }
if (mod.default !== undefined) { console.error('不应有 default export'); process.exit(1); }
console.log('name=' + mod.name + ' inject=' + JSON.stringify(mod.inject));
"

# ---------------------------------------------------------------------------
say "7. 写 profile"
# ---------------------------------------------------------------------------
DSH_HOME_DIR="${DSH_HOME:-$HOME/.dsh}"
PROFILE_DIR="$DSH_HOME_DIR/profiles/$PROFILE_NAME"
mkdir -p "$PROFILE_DIR"

# 插件路径按实际安装位置替换模板里的 /root/plugins。
sed "s|link:/root/plugins/ops-sentinel|link:$DSH_OPS_HOME/packages/ops/ops-sentinel|" \
  "$DSH_OPS_HOME/scripts/profile-template/package.json" > "$PROFILE_DIR/package.json"
cp "$DSH_OPS_HOME/scripts/profile-template/cordis.patch.yml" "$PROFILE_DIR/cordis.patch.yml"
echo "已写入 $PROFILE_DIR"

# ---------------------------------------------------------------------------
say "8. 安装 profile 依赖"
# ---------------------------------------------------------------------------
cd "$PROFILE_DIR"
corepack pnpm install --config.confirmModulesPurge=false 2>&1 | tail -8

# 第三方插件的构建脚本需要逐个批准；不批准安装会以 ERR_PNPM_IGNORED_BUILDS 失败。
# 只批准确实需要的，不用 --all。
for pkg in protobufjs; do
  corepack pnpm approve-builds "$pkg" >/dev/null 2>&1 || true
done
corepack pnpm install --config.confirmModulesPurge=false >/dev/null 2>&1 || true

# ---------------------------------------------------------------------------
say "9. 创建运行目录"
# ---------------------------------------------------------------------------
WORKSPACE_DIR="${DSH_OPS_WORKSPACE:-/var/dsh-ops/workspace}"
mkdir -p "$WORKSPACE_DIR/reports" "$WORKSPACE_DIR/audit" /var/dsh-ops/logs

if [ "$RUN_AS_USER" = "1" ] && id "$SERVICE_USER" >/dev/null 2>&1; then
  chown -R "$SERVICE_USER:$SERVICE_USER" /var/dsh-ops
  echo "已把 /var/dsh-ops 归属 $SERVICE_USER"
else
  echo "保持当前用户所有权（以 root 安装时建议改用服务账号运行）"
fi

# ---------------------------------------------------------------------------
say "10. 自检：配置可加载"
# ---------------------------------------------------------------------------
# dump-config 不启动服务，只验证 profile 能被组合出来且无 patch 警告。
if dsh --profile "$PROFILE_NAME" --dump-config >/tmp/dsh-ops-dump.yml 2>/tmp/dsh-ops-dump.err; then
  WARN=$(grep -c 'patch:' /tmp/dsh-ops-dump.err || true)
  if [ "$WARN" -ne 0 ]; then
    echo "⚠ 有 $WARN 条 patch 警告：" >&2
    grep 'patch:' /tmp/dsh-ops-dump.err >&2
  else
    echo "✓ 无 patch 警告"
  fi
  grep -q 'ops-sentinel' /tmp/dsh-ops-dump.yml && echo "✓ 插件行在配置里" || fail "插件行缺失"
else
  fail "dump-config 失败，见 /tmp/dsh-ops-dump.err"
fi

# ---------------------------------------------------------------------------
say "完成"
# ---------------------------------------------------------------------------
cat <<EOF

安装位置：$DSH_OPS_HOME
profile：  $PROFILE_DIR
工作区：   $WORKSPACE_DIR

下一步：
  1. 放 API key：echo 'DEEPSEEK_API_KEY=sk-...' > $DSH_HOME_DIR/.env && chmod 600 $DSH_HOME_DIR/.env
  2. 启动：dsh --profile $PROFILE_NAME
  3. 只绑回环（默认即是），从本地用 SSH 转发访问：
       ssh -L 3080:127.0.0.1:3080 <user>@<server>
     然后打开 http://127.0.0.1:3080/?token=<启动时打印的那串>

安全提醒：不要用 --host 0.0.0.0 暴露公网。需要外部访问时走 SSH 隧道或反向代理。
EOF
