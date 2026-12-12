#!/bin/sh
# 在 ops-web profile 上测真实巡检耗时。
#
# 上一次测错了 profile：headless 只有 dsh-base + dsh-headless，
# 不含 ops-sentinel，所以测的是"裸 DSH + bash"，不是巡检能力。
set -u

echo "== 确认 ops-web 里有插件 =="
cd "$HOME"
dsh --profile ops-web --dump-config 2>/dev/null | grep -c 'ops-sentinel'

echo
echo "== 跑巡检（ops-web，headless 模式由 --no-open 之外的方式触发）=="
echo "  说明：dsh 没有'一次性执行'子命令，这里用 web profile 的 CLI 直连测试不可行。"
echo "  改为从会话日志里取真实耗时。"
