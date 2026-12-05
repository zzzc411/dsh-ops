#!/bin/sh
# 给 config-editor 探针插件建 package.json 并链接 DSH 依赖。
#
# configEditor 的类型在 @deepseek-ai/dsh-config-editor，运行时由宿主提供；
# 插件只需能从自己的目录解析到 dsh-tools 等包。
set -eu

DEST=/root/plugins/config-editor-probe
DSH_NM="${DSH_GLOBAL_ROOT:-/usr/lib/node_modules/@deepseek-ai/dsh}/node_modules/@deepseek-ai"

cat > "$DEST/package.json" <<'JSON'
{
  "name": "config-editor-probe",
  "version": "0.0.1",
  "type": "module",
  "main": "index.ts"
}
JSON

mkdir -p "$DEST/node_modules/@deepseek-ai"
for pkg in dsh-tools dsh-config-editor cordis; do
  [ -d "$DSH_NM/$pkg" ] && ln -sfn "$DSH_NM/$pkg" "$DEST/node_modules/@deepseek-ai/$pkg" && echo "linked $pkg"
done

PATCH="$HOME/.dsh/profiles/ops-web/cordis.patch.yml"
if grep -q 'config-editor-probe' "$PATCH"; then
  echo "patch 里已有探针行"
else
  cat >> "$PATCH" <<'YAML'

# --- 临时探针：验证 configEditor 数据通道，验证完删除本段 ---
- insert:
    - id: config-editor-probe
      name: /root/plugins/config-editor-probe/index.ts
YAML
  echo "已追加探针行"
fi
