#!/bin/sh
# 按 workspaceRecord 的真实 schema 写入一条工作区记录。
#
# schema（dsh-workspace/lib/index.js:213）：
#   { path, title, sessionIds: string[], createdAt, updatedAt }
# 注意 id 不是记录字段——它是 workspaces 表的键。
# 上次手写时漏了 sessionIds，导致 expected array, received undefined，
# workspaceRegistry 起不来，连带 session-controller 全部 pending。
set -eu

STORAGE="$HOME/.dsh/storages/workspace.json"
WS="$HOME/buildcloud"

[ -f "$STORAGE" ] || { echo "找不到 $STORAGE" >&2; exit 1; }

# 停 web，避免与运行中的进程争用
if [ -f /tmp/dsh-ops-web.pid ]; then
  kill "$(cat /tmp/dsh-ops-web.pid)" 2>/dev/null || true
  sleep 2
fi

cp "$STORAGE" "$STORAGE.bak-$(date +%Y%m%d-%H%M%S)"

python3 - "$STORAGE" "$WS" <<'PY'
import json, sys, uuid, datetime, os

storage_path, ws_path = sys.argv[1], sys.argv[2]
data = json.load(open(storage_path, encoding='utf-8'))

# 幂等：已有指向该目录的记录就不重复加
for wid, rec in data['tables']['workspaces'].items():
    if rec.get('path') == ws_path:
        print(f'已存在：{wid} -> {ws_path}')
        sys.exit(0)

wid = 'ws-' + uuid.uuid4().hex[:16]
now = datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00', 'Z')

data['tables']['workspaces'][wid] = {
    'path': os.path.realpath(ws_path),
    'title': 'buildcloud',
    'sessionIds': [],
    'createdAt': now,
    'updatedAt': now,
}
ids = data['global'].setdefault('workspaceIds', [])
if wid not in ids:
    ids.append(wid)

json.dump(data, open(storage_path, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print(f'已写入 {wid} -> {os.path.realpath(ws_path)}')
PY

echo
echo "== 校验：模拟 DSH 的 schema 检查 =="
python3 - "$STORAGE" <<'PY'
import json, sys

d = json.load(open(sys.argv[1], encoding='utf-8'))
ok = True
for wid, rec in d['tables']['workspaces'].items():
    for field, typ in [('path', str), ('title', str), ('sessionIds', list),
                       ('createdAt', str), ('updatedAt', str)]:
        if field not in rec:
            print(f'  ✗ {wid} 缺字段 {field}')
            ok = False
        elif not isinstance(rec[field], typ):
            print(f'  ✗ {wid}.{field} 类型应为 {typ.__name__}')
            ok = False
if ok:
    print(f'  ✓ {len(d["tables"]["workspaces"])} 条记录字段齐全')
print('  workspaceIds:', d['global']['workspaceIds'])
PY
