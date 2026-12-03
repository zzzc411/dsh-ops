#!/usr/bin/env node
/**
 * 安装 git 钩子，把密钥扫描变成提交时的硬性拦截。
 *
 * 为什么需要钩子而不是只靠自觉：`pnpm run check` 需要人记得跑；pre-commit
 * 是被 git 强制调用的。两者并存——钩子是最后一道，脚本本身可在 CI 或手动跑。
 *
 * 用法：node scripts/install-hooks.mjs
 */
import { writeFileSync, chmodSync, existsSync, mkdirSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** pre-commit 内容：只扫暂存区，失败即中止提交。 */
const HOOK = `#!/bin/sh
# 由 scripts/install-hooks.mjs 生成。密钥扫描失败时阻止提交。
#
# 绕过方式（不推荐）：git commit --no-verify
# 若确实误报，应在该行加 \`secret-scan:allow <原因>\`，而不是绕过钩子。
set -e
cd "$(git rev-parse --show-toplevel)"
node scripts/check-secrets.mjs --staged
`

const hooksDir = execFileSync('git', ['rev-parse', '--git-path', 'hooks'], { cwd: ROOT, encoding: 'utf8' }).trim()
const absHooks = resolve(ROOT, hooksDir)
if (!existsSync(absHooks)) mkdirSync(absHooks, { recursive: true })

const target = join(absHooks, 'pre-commit')
writeFileSync(target, HOOK, { encoding: 'utf8' })
chmodSync(target, 0o755)
console.log(`✓ 已安装 pre-commit 钩子：${target}`)
console.log('  提交时会自动扫描暂存区；含密钥则中止。')
