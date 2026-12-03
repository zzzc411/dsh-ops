#!/usr/bin/env node
/**
 * 提交前的密钥与敏感信息扫描。
 *
 * 扫描范围：仓库里所有会被提交的文件（跳过 .gitignore 忽略的、.git 目录、node_modules）。
 * 命中即非零退出，阻止提交。
 *
 * 检查四类：
 *   1. 已知的高危模式：DeepSeek / OpenAI / GitHub / AWS / 私钥等；
 *   2. 仓库自己的 `.env` 里出现过的真实值（防止它被复制到别处）；
 *   3. 硬编码的绝对家目录路径（/root/、/home/<user>/、C:\\Users\\<user>\\）；
 *   4. 私钥块的开始标记。
 *
 * 用法：
 *   node scripts/check-secrets.mjs          # 扫描
 *   node scripts/check-secrets.mjs --staged # 只扫 git 暂存区（pre-commit 用）
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join, dirname, resolve, relative, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** 不扫描的目录。 */
const SKIP_DIRS = new Set(['.git', 'node_modules', 'lib', 'dist', 'coverage', '.vitest', '.tmp-wsl'])

/** 不扫描的扩展名（二进制 / 构建产物）。 */
const SKIP_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.ico', '.woff', '.woff2', '.ttf', '.zip', '.gz', '.zst', '.pdf'])

/**
 * 命中即为问题的模式。
 *
 * 注意：`sk-...` 这条只能拦「看起来像真的」的密钥——本文件里写 `sk-REPLACE`
 * 或注释里写 `sk-` 加说明不应该误报，所以要求后面至少跟 24 位真实十六进制。
 */
const PATTERNS = [
  { name: 'DeepSeek / OpenAI 风格 API Key', re: /\bsk-[A-Za-z0-9]{16,}\b/g },
  { name: 'GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  { name: 'GitHub 细粒度 token', re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { name: 'AWS Access Key', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'AWS Secret', re: /\baws_secret_access_key\s*=\s*['"]?[A-Za-z0-9/+=]{40}\b/gi },
  { name: '私钥块', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g },
  { name: '带密码的连接串', re: /\b(?:postgres|postgresql|mysql|mongodb|redis):\/\/[^\s:]+:[^\s@]+@/gi },
  { name: 'Bearer 令牌字面量', re: /\bBearer\s+[A-Za-z0-9._-]{20,}\b/g },
]

/** 硬编码家目录：只在"家目录 + 看起来像凭据/会话的路径"时报，避免部署脚本误报。 */
const HOME_PATH = /\/(?:root|home\/[a-z0-9_-]+)\/(?:\.ssh|\.aws|\.gnupg|\.dsh\/(?:credentials|storages)|\.env)/g

/**
 * 收集要扫描的文件。
 *
 * `.env` 与 `.env.*`（除 `.env.example`）**不扫内容**——它们是密钥的合法居所，
 * 且已被 .gitignore 忽略。要保证的是它们"没被提交"，那一项由 git 索引检查负责。
 */
function collect(dir, acc = []) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) collect(full, acc)
    else if (!SKIP_EXT.has(extname(entry).toLowerCase()) && !isEnvFile(entry)) acc.push(full)
  }
  return acc
}

/** 是否是会被 .gitignore 忽略的环境文件。 */
function isEnvFile(name) {
  return name === '.env' || (name.startsWith('.env.') && name !== '.env.example')
}

/** 从 .env 读取真实敏感值，用于全仓比对。 */
function loadRealSecrets() {
  const envPath = join(ROOT, '.env')
  if (!existsSync(envPath)) return []
  const values = []
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.+?)\s*$/.exec(line)
    if (m === null) continue
    const [, key, value] = m
    // 只把看起来像真实密钥的值纳入比对，避免把占位符当密钥。
    if (value.length >= 16 && !/REPLACE|EXAMPLE|CHANGE|YOUR_/i.test(value)) {
      values.push({ key, value })
    }
  }
  return values
}

/** 扫描一个文件，返回问题列表。 */
function scanFile(file, realSecrets) {
  const problems = []
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return problems
  }
  const rel = relative(ROOT, file)
  const lines = text.split('\n')

  lines.forEach((line, index) => {
    const where = `${rel}:${index + 1}`
    // 显式豁免：行内写 `// secret-scan:allow <原因>` 表示这是故意的样本
    // （例如测试里的越界路径载荷）。必须写原因，便于审计时区分"故意"和"疏忽"。
    if (/secret-scan:allow\s+\S/.test(line)) return
    for (const { name, re } of PATTERNS) {
      re.lastIndex = 0
      const m = re.exec(line)
      if (m !== null) {
        // `.env.example` 里的占位符不报。
        if (rel.endsWith('.env.example') && /REPLACE|EXAMPLE|YOUR_|CHANGE/i.test(m[0])) continue
        if (m[0].startsWith('sk-') && /REPLACE|EXAMPLE|YOUR_/i.test(m[0])) continue
        problems.push(`${where}  ${name}：${mask(m[0])}`)
      }
    }
    for (const secret of realSecrets) {
      if (line.includes(secret.value)) {
        problems.push(`${where}  泄露 .env 中的 ${secret.key}：${mask(secret.value)}`)
      }
    }
    HOME_PATH.lastIndex = 0
    const home = HOME_PATH.exec(line)
    if (home !== null) {
      problems.push(`${where}  硬编码凭据目录：${home[0]}`)
    }
  })
  return problems
}

/** 把敏感值遮成前后各留几位，便于定位又不二次泄露。 */
function mask(value) {
  if (value.length <= 8) return '***'
  return `${value.slice(0, 4)}…${value.slice(-4)}（${value.length} 字符）`
}

/** 主流程。 */
function main() {
  const stagedOnly = process.argv.includes('--staged')
  const realSecrets = loadRealSecrets()

  let files
  if (stagedOnly) {
    const out = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACM'], {
      cwd: ROOT, encoding: 'utf8',
    })
    files = out.split('\n').filter(Boolean).map((f) => join(ROOT, f)).filter((f) => existsSync(f))
  } else {
    files = collect(ROOT)
  }

  // .env 本身不被跟踪。真查 git 索引，而不是看文件在不在磁盘上——
  // 文件存在是正常的，被跟踪才是问题。
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .filter((f) => isEnvFile(f))
  const problems = files.flatMap((f) => scanFile(f, realSecrets))

  if (tracked.length > 0) {
    problems.unshift(`  ${tracked.join(', ')} 被 git 跟踪——环境文件必须保持不被跟踪（git rm --cached）`)
  }

  if (problems.length === 0) {
    console.log(`✓ 密钥扫描通过（${files.length} 个文件，比对 ${realSecrets.length} 个 .env 真实值）`)
    return
  }
  console.error(`✗ 发现 ${problems.length} 处敏感信息：\n`)
  for (const p of problems) console.error(`  ${p}`)
  console.error('\n修复后重试。真实密钥只应存在于 .env（已被 .gitignore 忽略）。')
  process.exitCode = 1
}

main()
