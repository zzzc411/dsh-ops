#!/bin/sh
# 验证 preset 层的 patch 是否安全：把 profile patch 应用后看 preset 还剩哪些插件。
#
# 风险：DSH 的 patch 对 group 的 config 是整体替换。如果我在 preset-standard
# 的 plugins 里只列了几项，可能把其它必要插件（persona-less、goal、skill 等）删掉。
# 这个脚本用来确认到底删了什么。
set -eu

DUMP=/tmp/preset-check.yml
ERR=/tmp/preset-check.err

dsh --profile "${DSH_OPS_PROFILE:-ops-web}" --dump-config > "$DUMP" 2> "$ERR" || true

echo "== patch 警告 =="
grep 'patch:' "$ERR" || echo "（无）"

echo
echo "== preset-standard 的 plugins 条目数 =="
awk '/^- id: preset-standard$/{f=1;next} f&&/^- id: /{exit} f' "$DUMP" | grep -c '^      - id:' || echo 0

echo
echo "== preset 里的插件 id 列表 =="
awk '/^- id: preset-standard$/{f=1;next} f&&/^- id: /{exit} f' "$DUMP" | grep '^      - id:' | sed 's/^      - id: //'
