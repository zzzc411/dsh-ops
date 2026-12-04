#!/bin/sh
# 把 restrict-probe 装进 WSL 的 ops-web profile，用于验证 tools.restrict 的会话隔离。
#
# 这是一次性验证工具，不属于产品代码。验证完应撤销。
set -eu

SRC=/mnt/d/Users/ASUS/Desktop/DSH/dsh-ops/scripts/probe/restrict-probe.ts
DEST=/root/plugins/restrict-probe

mkdir -p "$DEST"
cp "$SRC" "$DEST/index.ts"

cat > "$DEST/package.json" <<'JSON'
{
  "name": "restrict-probe",
  "version": "0.0.1",
  "type": "module",
  "main": "index.ts"
}
JSON

echo "已写入 $DEST："
ls "$DEST"

# 在 profile 里插入这一行。用完把这一段删掉即可。
PATCH="$HOME/.dsh/profiles/ops-web/cordis.patch.yml"
if grep -q 'restrict-probe' "$PATCH"; then
  echo "profile 里已有 restrict-probe 行"
else
  cat >> "$PATCH" <<'YAML'

# --- 临时验证插件，验证 tools.restrict 的会话隔离后删除本段 ---
- insert:
    - id: restrict-probe
      name: /root/plugins/restrict-probe/index.ts
YAML
  echo "已追加到 $PATCH"
fi
