#!/bin/sh
# 验证 ops-sentinel 的 client 半区能否被 DSH 的模块系统解析。
#
# 模拟 ClientModuleRegistry.resolveMeta 的三步：解析包 → 读 dsh.client → 找 ./client 导出。
# 任一步失败对应 boot graph 里缺行的原因。
set -eu

PROFILE=/root/.dsh/profiles/ops-web
PKG_DIR=/root/plugins/ops-sentinel

echo "== 1. profile node_modules 里的链接 =="
ls -la "$PROFILE/node_modules/@zzzc411/" 2>/dev/null || echo "  （无 @zzzc411 目录）"

echo
echo "== 2. 从 profile 目录解析包（模拟 createRequire(baseUrl)）=="
node --input-type=module -e "
import { createRequire } from 'node:module'
const req = createRequire('$PROFILE/')
try {
  const p = req.resolve('@zzzc411/ops-sentinel/package.json')
  console.log('  解析成功:', p)
} catch (e) {
  console.log('  解析失败:', e.message.split('\n')[0])
}
"

echo
echo "== 3. package.json 的 dsh.client 与 ./client 导出 =="
node --input-type=module -e "
import { readFileSync } from 'node:fs'
const pkg = JSON.parse(readFileSync('$PKG_DIR/package.json', 'utf8'))
console.log('  dsh.client:', JSON.stringify(pkg.dsh?.client))
console.log('  ./client 导出:', JSON.stringify(pkg.exports?.['./client']))
"

echo
echo "== 4. lib/client.js 是否存在 =="
ls -la "$PKG_DIR/lib/client.js" 2>/dev/null || echo "  缺失"
