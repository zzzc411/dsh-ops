#!/bin/sh
# 拉取并对比官方与我们的 client.js 头部。
#
# 目的：确认打包形态差异。DSH 的 combo 路由要求 client.js 是「注册队列」形态
# （调用 __DSH_REGISTRATION_QUEUE__ 或 registerClientPlugin 之类的全局注册器），
# 而不是普通 ESM 模块——esbuild 直出的是后者，注册因此静默不生效。
set -eu

IP="$(hostname -I | awk '{print $1}')"
BASE="http://$IP:3080"

echo "== 官方 client.js 头部 =="
curl -s "$BASE/plugins/??@deepseek-ai/dsh-client-ui-context-menu/client.js" | head -c 500
echo
echo
echo "== 我们的 client.js 头部 =="
curl -s "$BASE/plugins/??@zzzc411/ops-sentinel/client.js" | head -c 500
echo
