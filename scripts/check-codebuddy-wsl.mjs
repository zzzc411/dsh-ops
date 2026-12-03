#!/usr/bin/env node
/**
 * 校验 WSL 里的 codebuddy 凭据状态：激活账号、令牌是否过期。
 *
 * 只打印昵称与到期时间，不打印任何令牌内容。
 */
import { readFileSync, existsSync } from 'node:fs'

const file = process.argv[2] ?? '/root/.dsh/.codebuddy-cli-accounts.json'
if (!existsSync(file)) {
  console.error(`不存在：${file}`)
  process.exit(1)
}

const data = JSON.parse(readFileSync(file, 'utf8'))
const active = data.accounts?.[data.activeId]
if (active === undefined) {
  console.error('activeId 指向不存在的账号')
  process.exit(1)
}

const expires = new Date(active.expiresAtMs)
const now = new Date()
const daysLeft = Math.floor((expires.getTime() - now.getTime()) / 86_400_000)

console.log(`激活账号：${active.nickname}`)
console.log(`域：${active.domain}`)
console.log(`id：${active.id}`)
console.log(`令牌到期：${expires.toISOString()}（${daysLeft} 天）`)
console.log(`令牌状态：${daysLeft > 0 ? '有效' : '已过期，需要重新登录'}`)
console.log(`refreshToken：${active.refreshToken ? '有' : '无（过期后无法自动续期）'}`)
