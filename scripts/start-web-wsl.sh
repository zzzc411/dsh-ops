#!/bin/sh
# 在 WSL 里启动 DSH web，绑定到 WSL 网卡 IP，让 Windows 宿主的浏览器能访问。
#
# 为什么不用 127.0.0.1：DSH 默认只绑回环，而 WSL2 的回环与宿主不共享，
# 宿主的浏览器访问不到。绑网卡 IP 是最省事的方式（生产环境仍应只绑回环 + 反代）。
#
# 用法：
#   sh scripts/start-web-wsl.sh          启动
#   sh scripts/start-web-wsl.sh --stop   停止
set -eu

PORT="${DSH_OPS_PORT:-3080}"
LOG=/tmp/dsh-ops-web.log
PIDFILE=/tmp/dsh-ops-web.pid

if [ "${1:-}" = "--stop" ]; then
  if [ -f "$PIDFILE" ]; then
    kill "$(cat "$PIDFILE")" 2>/dev/null || true
    rm -f "$PIDFILE"
  fi
  echo "已停止"
  exit 0
fi

IP=$(hostname -I | awk '{print $1}')
if [ -z "$IP" ]; then
  echo "拿不到 WSL 网卡 IP" >&2
  exit 1
fi

# 停掉上一次的实例。按 pid 文件停，不用 pkill -f：
# `pkill -f "dsh --profile ops-web"` 会匹配到本脚本自己的命令行，
# 在 nohup 场景下把启动它的父 shell 一起杀掉，表现为"启动后立刻消失"。
if [ -f "$PIDFILE" ]; then
  kill "$(cat "$PIDFILE")" 2>/dev/null || true
  rm -f "$PIDFILE"
  sleep 2
fi

echo "绑定地址：$IP:$PORT"
cd /root
# --trusted-host 让 /api 的浏览器信任检查接受这个 authority，
# 否则页面能打开但 API 调用会被拒。
#
# 用 setsid 把进程放进新的会话，并让 stdin/stdout 完全脱离当前终端：
# WSL 在最后一个前台会话结束时可能回收同会话的子进程，普通 nohup 撑不住，
# 表现为"启动成功但下一条 wsl 命令里进程已经没了"。
setsid dsh --profile ops-web --no-open \
  --host "$IP" --port "$PORT" \
  --trusted-host "$IP:$PORT" \
  > "$LOG" 2>&1 < /dev/null &
echo $! > "$PIDFILE"

# 等到日志里出现 token URL 或超时。
i=0
while [ $i -lt 60 ]; do
  if grep -q 'token=' "$LOG" 2>/dev/null; then
    break
  fi
  if ! kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
    echo "✗ 进程已退出，日志：" >&2
    tail -20 "$LOG" >&2
    exit 1
  fi
  sleep 1
  i=$((i + 1))
done

if grep -q 'token=' "$LOG"; then
  grep -o 'http://[^ ]*token=[A-Za-z0-9_-]*' "$LOG" | head -1 > /tmp/dsh-ops-url.txt
  echo "✓ 已监听 $IP:$PORT"
  echo "登录 URL：$(cat /tmp/dsh-ops-url.txt)"
  echo "（同时写入 /tmp/dsh-ops-url.txt）"
else
  echo "✗ 超时未见 token URL，日志末尾：" >&2
  tail -20 "$LOG" >&2
  exit 1
fi
