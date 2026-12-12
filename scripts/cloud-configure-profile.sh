#!/bin/sh
# 把 profile 从"WSL 测试配置"改成"云端生产配置"。
#
# 三处必须改：
#   1. 路径：模板还是旧的 /var/dsh-ops/workspace/reports，云端用新结构
#   2. 模型：codebuddy 账号只在本地有，云端用 DeepSeek API
#   3. Redis：云端是容器映射 127.0.0.1:16379，不是 6379
#
# 另外去掉 WSL 夹具相关的 logRoots 与 agentLogPaths。
set -eu

PROFILE="$HOME/.dsh/profiles/ops-web"
FILE="$PROFILE/cordis.patch.yml"
BACKUP="$FILE.bak-cloud"

[ -f "$BACKUP" ] || cp "$FILE" "$BACKUP"
echo "备份：$BACKUP"

python3 - "$FILE" <<'PY'
import re, sys

path = sys.argv[1]
text = open(path, encoding='utf-8').read()

# 1. 路径改成新结构
text = text.replace(
    "reportDir: '/var/dsh-ops/workspace/reports'",
    "reportDir: '/var/dsh-ops/workspace/global/reports'")
text = text.replace(
    "auditDir: '/var/dsh-ops/workspace/audit'",
    "auditDir: '/var/dsh-ops/audit'")

# 2. 去掉 WSL 夹具日志根
text = text.replace(
    "logRoots: ['/var/log', '/var/log/ops-fixtures', '/var/run', '/proc']",
    "logRoots: ['/var/log', '/var/run', '/proc']")

# 3. Redis 端口：云端容器映射 16379
text = text.replace("redisPort: 6379", "redisPort: 16379")

# 4. 模型换成 DeepSeek（云端没有 codebuddy 账号）
text = text.replace(
    """    provider: codebuddy-cli
    model: hy4flash-free""",
    """    provider: deepseek-official
    model: deepseek-v4.1-flash""")

# 5. 去掉指向 WSL 夹具的 agentLogPaths
text = re.sub(
    r"\n *agentLogPaths:\n *- /var/log/ops-fixtures/ai-service\.log",
    "\n        agentLogPaths: []",
    text)

open(path, 'w', encoding='utf-8').write(text)
print("已改写配置")
PY

echo
echo "== 改后的关键配置 =="
grep -nE 'logRoots|reportDir|auditDir|tracesDir|redisPort|agentLogPaths|provider:|model:' "$FILE" | head -14

echo
echo "== 语法检查 =="
dsh --profile ops-web --dump-config > /tmp/cfg.yml 2>/tmp/cfg.err
echo "  exit=$?"
grep 'patch:' /tmp/cfg.err | head -5 || echo "  无 patch 警告"
