#!/usr/bin/env node
/**
 * 把宿主的 codebuddy 凭据复制进 WSL，并把激活账号切到指定昵称。
 *
 * 为什么需要单独一步：`.codebuddy-cli-accounts.json` 里是完整的 accessToken
 * 与 refreshToken，不属于任何仓库，也不该进 git。这个脚本只做文件层面的搬运
 * 与 activeId 的改写，不打印任何令牌内容。
 *
 * 用法：
 *   node scripts/setup-codebuddy-wsl.mjs <源文件> <目标文件> [账号昵称]
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname } from 'node:path'

const [src, dest, nickname] = process.argv.slice(2)
if (src === undefined || dest === undefined) {
  console.error('用法：node scripts/setup-codebuddy-wsl.mjs <源文件> <目标文件> [账号昵称]')
  process.exit(2)
}
if (!existsSync(src)) {
  console.error(`源文件不存在：${src}`)
  process.exit(1)
}

const data = JSON.parse(readFileSync(src, 'utf8'))
const accounts = data.accounts ?? {}
const ids = Object.keys(accounts)

console.log(`账户数：${ids.length}`)
for (const id of ids) {
  const account = accounts[id]
  const active = id === data.activeId ? ' ← 当前激活' : ''
  console.log(`  ${id}  昵称=${account.nickname}  域=${account.domain}${active}`)
}

if (nickname !== undefined) {
  const target = ids.find((id) => accounts[id].nickname === nickname)
  if (target === undefined) {
    console.error(`\n找不到昵称为 "${nickname}" 的账户`)
    process.exit(1)
  }
  data.activeId = target
  console.log(`\n激活账号已切到：${nickname}（${target}）`)
}

mkdirSync(dirname(dest), { recursive: true })
writeFileSync(dest, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
console.log(`已写入：${dest}（权限 600）`)
console.log('未打印任何令牌内容。')
