#!/usr/bin/env node
/**
 * 安装 git 钩子。pre-commit 依次跑两项检查，任一失败则中止提交：
 *   1. 密钥扫描（`check-secrets.mjs --staged`）——保护凭据；
 *   2. 提交前审查（`review-staged.mjs`）——确定性规则，不含模型调用。
 *
 * 为什么不把语义 review 放进钩子：调用 LLM 会让每次提交等几十秒到几分钟、
 * 消耗额度，且网络抖动会让提交莫名失败。需要判断设计是否合理、边界是否被突破时，
 * 用 `skills/code-review/SKILL.md` 手动发起。
 *
 * 用法：node scripts/install-hooks.mjs
 */
import { writeFileSync, chmodSync, existsSync, mkdirSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** pre-commit 内容：两项检查，顺序固定。 */
const HOOK = `#!/bin/sh
# 由 scripts/install-hooks.mjs 生成。任一项失败都会阻止提交。
#
# 绕过方式（不推荐）：git commit --no-verify
# 若确实误报，密钥扫描用 \`secret-scan:allow <原因>\`，
# 规则审查用 \`review:allow <原因>\`，而不是绕过钩子。
set -e
cd "$(git rev-parse --show-toplevel)"

echo "→ 密钥扫描"
node scripts/check-secrets.mjs --staged

echo "→ 提交前审查"
node scripts/review-staged.mjs
`

const hooksDir = execFileSync('git', ['rev-parse', '--git-path', 'hooks'], { cwd: ROOT, encoding: 'utf8' }).trim()
const absHooks = resolve(ROOT, hooksDir)
if (!existsSync(absHooks)) mkdirSync(absHooks, { recursive: true })

const target = join(absHooks, 'pre-commit')
writeFileSync(target, HOOK, { encoding: 'utf8' })
chmodSync(target, 0o755)
console.log(`✓ 已安装 pre-commit 钩子：${target}`)
console.log('  提交时依次跑：密钥扫描 → 提交前审查；任一失败即中止。')
console.log('  语义 review 不在钩子里（会调用模型），用 skills/code-review/SKILL.md 手动发起。')
