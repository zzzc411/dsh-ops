#!/bin/sh
# 在云服务器上从零部署 dsh-ops（一次性走完，可重入）。
#
# 与 scripts/install.sh 的分工：
#   install.sh  通用安装（任何 Linux）
#   本脚本      云端特定适配（HTTPS 不通、profile 归属、工作区、模型名）
#
# 用法：
#   DSH_CLOUD_SSH_KEY=~/.ssh/deploy_key sh scripts/cloud-deploy.sh
#
# 前提：目标机已装 Node 24 与 dsh；本机有 SSH 访问权。
set -eu

HOST="${DSH_CLOUD_HOST:?需要设置 DSH_CLOUD_HOST（如 ubuntu@example.com）}"
KEY="${DSH_CLOUD_SSH_KEY:-}"
SSH_OPTS="-o BatchMode=yes -o ConnectTimeout=15"
[ -n "$KEY" ] && SSH_OPTS="$SSH_OPTS -i $KEY"

say() { printf '\n== %s ==\n' "$1"; }
run() { ssh $SSH_OPTS "$HOST" "$@"; }

say "1. 检查目标机"
run "command -v dsh >/dev/null && dsh --version || { echo 'dsh 未安装'; exit 1; }"
run "node -v"
run "free -m | sed -n '2p'"

say "2. 获取代码（HTTPS 不通，用 SSH）"
# 云端 HTTPS 到 GitHub 常超时，走 SSH 更稳。
run "cd /tmp && rm -rf dsh-ops-bootstrap && \
  GIT_SSH_COMMAND='ssh -i ~/.ssh/deploy_key -o IdentitiesOnly=yes' \
  git clone --quiet --depth 1 git@github.com:zzzc411/dsh-ops.git dsh-ops-bootstrap"

say "3. 安装（装到用户目录，DSH 不该以 root 跑）"
run "cd /tmp/dsh-ops-bootstrap && \
  DSH_OPS_HOME=\$HOME/dsh-ops \
  DSH_OPS_REPO=git@github.com:zzzc411/dsh-ops.git \
  GIT_SSH_COMMAND='ssh -i ~/.ssh/deploy_key -o IdentitiesOnly=yes' \
  sh scripts/install.sh" || echo "  （install.sh 尾部可能因权限失败，继续）"

say "4. 构建 client 半区（install.sh 不含这一步）"
run "cd \$HOME/dsh-ops && node scripts/build-client.mjs"

say "5. 建工作区目录"
run "sudo mkdir -p /var/dsh-ops/{workspace,config,traces,audit,logs} && \
  sudo chown -R \$(id -un):\$(id -gn) /var/dsh-ops"
run "cd \$HOME/dsh-ops && sh scripts/init-workspace.sh /var/dsh-ops | tail -5"

say "完成"
cat <<'EOF'

下一步（需要人工确认的点）：
  1. 放 API key：把 DEEPSEEK_API_KEY 写进目标机 ~/.dsh/.env，chmod 600
  2. 改 profile 配置：reportDir/auditDir 指向新结构、redisPort 按实际、模型用官方名
  3. 注册工作区：见 scripts/cloud-add-workspace.sh 里的 workspaceRecord schema
  4. 启动：dsh --profile ops-web --no-open --host 127.0.0.1 --port 3080

云端特有的三个坑（都实测踩过）：
  - HTTPS 到 GitHub 超时 → 必须用 SSH + deploy key
  - workspaceRecord 必须有 sessionIds 数组，缺了会让 workspaceRegistry 起不来
  - 模型名要按 /models 返回的 id 填，deepseek-v4.1-flash 是 CodeBuddy 侧的命名
EOF
