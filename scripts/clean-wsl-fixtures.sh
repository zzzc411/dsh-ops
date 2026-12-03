#!/bin/sh
# 清理第 1 轮实测时写进生产日志的测试数据。
#
# 那时 seed-wsl-fixtures.sh 直接往 /var/log/nginx/error.log 与 /var/log/syslog
# 追加，每轮巡检都要花力气分辨真假。现在夹具改写到 /var/log/ops-fixtures，
# 本脚本把历史污染删掉。
#
# 只删带明确标记的行（内容含我们写死的那几条），不按时间截断，
# 避免误删真实日志。
set -eu

echo "== 清理 /var/log/nginx/error.log 里的夹具行 =="
if [ -f /var/log/nginx/error.log ]; then
  BEFORE=$(sudo wc -l < /var/log/nginx/error.log)
  # 我们写过的那几条特征：PID 恒为 1234、client 为 10.0.0.5/10.0.0.9、路径 /api/x
  sudo sh -c "grep -vE '1234#1234|/api/x HTTP/1.1' /var/log/nginx/error.log > /tmp/nginx-err.clean || true"
  sudo sh -c "cat /tmp/nginx-err.clean > /var/log/nginx/error.log"
  sudo rm -f /tmp/nginx-err.clean
  AFTER=$(sudo wc -l < /var/log/nginx/error.log)
  echo "  $BEFORE 行 → $AFTER 行"
fi

echo "== 清理 /var/log/syslog 里的夹具行 =="
if [ -f /var/log/syslog ]; then
  BEFORE=$(sudo wc -l < /var/log/syslog)
  # 特征：主机名写成 ubuntu（本机是 LAPTOP-*）、PID 9999/777、文本含 test-oom
  sudo sh -c "grep -vE 'ubuntu kernel: \[12345\.678\]|ubuntu app\[777\]' /var/log/syslog > /tmp/syslog.clean || true"
  sudo sh -c "cat /tmp/syslog.clean > /var/log/syslog"
  sudo rm -f /tmp/syslog.clean
  AFTER=$(sudo wc -l < /var/log/syslog)
  echo "  $BEFORE 行 → $AFTER 行"
fi

echo "完成。"
echo "注意：syslog 由 rsyslog/systemd-journald 持有，清理后可能被追加新行——那才是真实日志。"
