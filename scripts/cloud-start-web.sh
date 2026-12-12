#!/bin/sh
# 在云端后台启动 DSH web。
#
# 只绑 127.0.0.1：云端是公网机器，DSH 没有用户体系，
# 必须经 SSH 隧道访问（见 deploy/SERVER-DEPLOY.md §1）。
#
# 用 setsid 脱离终端，否则 SSH 断开时进程会被 SIGHUP 杀掉。
set -eu

LOG=/tmp/dsh-ops-web.log
PIDFILE=/tmp/dsh-ops-web.pid

# 已在跑就先停
if [ -f "$PIDFILE" ]; then
  old=$(cat "$PIDFILE" 2>/dev/null || true)
  if [ -n "$old" ] && kill -0 "$old" 2>/dev/null; then
    kill "$old" 2>/dev/null || true
    sleep 2
    echo "已停止旧进程 $old"
  fi
  rm -f "$PIDFILE"
fi

echo "== 启动 =="
setsid dsh --profile ops-web --no-open --host 127.0.0.1 --port 3080 > "$LOG" 2>&1 &
echo $! > "$PIDFILE"

# 等端口就绪
for i in $(seq 1 40); do
  if grep -q 'listening on' "$LOG" 2>/dev/null; then
    break
  fi
  if grep -qiE 'error|failed' "$LOG" 2>/dev/null; then
    echo "启动失败，日志："
    tail -20 "$LOG"
    exit 1
  fi
  sleep 2
done

echo "== 日志 =="
cat "$LOG" | head -15

echo
echo "== 端口 =="
ss -tln 2>/dev/null | grep 3080 || echo "  3080 未监听"

echo
echo "== 进程内存 =="
pid=$(cat "$PIDFILE")
awk '/VmRSS/{printf "  RSS = %d MB\n", $2/1024}' "/proc/$pid/status" 2>/dev/null || echo "  读不到"

echo
echo "== 登录 URL =="
grep -oE 'http://127\.0\.0\.1:3080/\?token=[A-Za-z0-9_-]+' "$LOG" | head -1
