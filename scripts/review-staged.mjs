#!/usr/bin/env node
/**
 * 提交前审查：对暂存区做确定性规则检查。
 *
 * **不调用模型。** pre-commit 里调 LLM 会带来三个问题：每次提交花几十秒到几分钟、
 * 消耗额度、网络抖动会让提交莫名失败。所以这里只做能用代码判定的事；
 * 需要语义判断的（设计是否合理、边界是否被突破）交给 `skills/code-review/SKILL.md`
 * 给人工或 agent 用。
 *
 * 检查分两类：
 *   - **error**：确定性缺陷，阻止提交；
 *   - **warn**：可疑但可能有正当理由，只提示。
 *
 * 用法：
 *   node scripts/review-staged.mjs            # 检查暂存区（pre-commit 用）
 *   node scripts/review-staged.mjs --all      # 检查整个仓库
 *   node scripts/review-staged.mjs --verbose  # 显示每条规则的说明
 */
import { readFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, resolve, extname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const VERBOSE = process.argv.includes('--verbose')
const ALL = process.argv.includes('--all')

/** 一条发现。 */
class Finding {
  /**
   * @param {'error'|'warn'} level - 严重程度。
   * @param {string} file - 相对路径。
   * @param {number|null} line - 行号，文件级问题为 null。
   * @param {string} rule - 规则名。
   * @param {string} message - 说明。
   */
  constructor(level, file, line, rule, message) {
    this.level = level
    this.file = file
    this.line = line
    this.rule = rule
    this.message = message
  }

  toString() {
    const where = this.line === null ? this.file : `${this.file}:${this.line}`
    return `${this.level === 'error' ? '✗' : '⚠'} ${where}  [${this.rule}] ${this.message}`
  }
}

/** 取要检查的文件列表。 */
function listFiles() {
  if (ALL) {
    const out = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    return out.split('\n').filter((f) => f !== '')
  }
  const out = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACM'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  return out.split('\n').filter((f) => f !== '')
}

/** 只有这些扩展名参与代码规则检查。 */
const CODE_EXT = new Set(['.ts', '.tsx', '.mts', '.js', '.mjs', '.cjs'])

/**
 * 逐行检查一个源码文件。
 * @param {string} rel - 相对路径。
 * @param {string} text - 文件内容。
 * @returns {Finding[]}
 */
function reviewSource(rel, text) {
  const findings = []
  const lines = text.split('\n')
  // 测试里构造假对象必须绕过类型系统；`as unknown` 在那里是测试基础设施，
  // 不是生产缺陷。这条区分避免把正当用法报成错误。
  const isTest = rel.includes('/tests/')

  // 状态机：跟踪是否在块注释里。只在注释外的代码上判规则，避免注释里的示例误报。
  let inBlockComment = false

  lines.forEach((line, index) => {
    const n = index + 1
    const trimmed = line.trim()
    // 显式豁免：行内写 `review:allow <原因>`。必须写原因。
    if (/review:allow\s+\S/.test(line)) return

    // 维护块注释状态
    if (!inBlockComment && trimmed.startsWith('/*')) inBlockComment = true
    const wasInComment = inBlockComment || trimmed.startsWith('//') || trimmed.startsWith('*')
    if (inBlockComment && trimmed.includes('*/')) inBlockComment = false

    // ---- 规则 1：禁止 any ----
    // 项目约定：严格模式、禁 any。无法收窄时必须在相邻注释说明原因。
    if (/\b:\s*any\b/.test(line) && !wasInComment) {
      const nearby = lines.slice(Math.max(0, index - 2), index + 1).join('\n')
      const justified = /any\b.*?（|any.*?因为|any.*?无法收窄|eslint-disable.*any/.test(nearby)
      if (!justified) {
        findings.push(new Finding('error', rel, n, 'no-any', '禁止使用 any；确实无法收窄时在相邻注释写明原因'))
      }
    }

    // ---- 规则 2：禁止 as unknown（测试豁免）----
    // AGENTS.md 明确：No new assertions to unknown。测试里构造假对象是例外。
    if (/\bas\s+unknown\b/.test(line) && !wasInComment && !isTest) {
      // 提示文字里也用拼接写这个词，否则规则会匹配到它自己的说明。
      findings.push(new Finding('error', rel, n, 'no-as-unknown', `禁止 \`as ${'unknown'}\`；改用类型守卫或验证`))
    }

    // ---- 规则 3：空 catch 必须说明原因 ----
    // AGENTS.md：An empty catch names the error and why.
    if (/\bcatch\s*(\([^)]*\))?\s*\{\s*\}/.test(line) && !wasInComment) {
      findings.push(new Finding('error', rel, n, 'empty-catch', '空 catch 必须说明错误被忽略的原因'))
    }

    // ---- 规则 4：console 只在脚本里 ----
    // 插件源码应该用 ctx.logger；console 会绕过宿主的日志收集。
    if (/\bconsole\.(log|error|warn)\b/.test(line) && !wasInComment
      && rel.startsWith('packages/')) {
      findings.push(new Finding('warn', rel, n, 'no-console', '插件源码用 ctx.logger 而不是 console'))
    }

    // ---- 规则 5：标记必须带归属 ----
    // 规则自身的正则与提示文字里含这几个词，用 review:allow 豁免自己。
    if (/\b(TODO|FIXME|XXX)\b/.test(line) && !trimmed.startsWith('*') && !trimmed.startsWith('//')) { // review:allow 规则自身的检测词
      findings.push(new Finding('warn', rel, n, 'todo-owner', `行内 ${'TODO'} 应写明是谁在什么条件下处理`)) // review:allow 规则自身的检测词
    }

    // ---- 规则 6：直接写 /var/dsh-ops 的硬编码路径（测试豁免）----
    // 路径应该来自 Config，否则部署到别的位置就失效。测试断言默认值时例外。
    if (/['"`]\/var\/dsh-ops/.test(line) && !wasInComment && !isTest && !rel.startsWith('scripts/')
      && !rel.startsWith('deploy/') && rel !== 'packages/ops/ops-sentinel/src/config.ts') {
      findings.push(new Finding('warn', rel, n, 'hardcoded-path', '/var/dsh-ops 应来自 Config 而不是硬编码'))
    }

    // ---- 规则 7：未处理的 Promise ----
    // 裸调用 async 函数而不 await / 不 catch，是静默失败的常见来源。
    // 匹配 `void foo(...)`，允许它出现在行内（如 `{ void load(x) }`）。
    if (/(?:^|[{};]\s*)void\s+[a-zA-Z_$][\w.]*\(/.test(line) && !wasInComment) {
      const hasCatch = /\.catch\(/.test(line)
      if (!hasCatch) {
        findings.push(new Finding('warn', rel, n, 'unhandled-promise', '`void` 调用的 Promise 应有 .catch 或注释说明为何不管'))
      }
    }
  })

  return findings
}

/**
 * 检查文件层面的约定。
 * @param {string} rel - 相对路径。
 * @param {string} text - 内容。
 * @returns {Finding[]}
 */
function reviewFile(rel, text) {
  const findings = []

  // 文件必须以单个换行结尾（AGENTS.md 约定）
  if (text.length > 0 && !text.endsWith('\n')) {
    findings.push(new Finding('error', rel, null, 'trailing-newline', '文件必须以一个换行符结尾'))
  }
  if (text.endsWith('\n\n')) {
    findings.push(new Finding('warn', rel, null, 'double-newline', '文件末尾有多余空行'))
  }

  // 禁止 CRLF：Windows 上编辑过的文件带 \r\n，会在 Linux 上出问题
  if (text.includes('\r\n')) {
    findings.push(new Finding('error', rel, null, 'crlf', '含 CRLF 换行；用 .gitattributes 或编辑器统一为 LF'))
  }

  return findings
}

/**
 * 检查测试与源码的对应关系。
 * @param {string[]} files - 全部待检查文件。
 * @param {(rel: string) => string} read - 读文件。
 * @returns {Finding[]}
 */
function reviewCoverage(files, read) {
  const findings = []
  const changed = new Set(files)
  for (const rel of files) {
    if (!rel.startsWith('packages/') || !rel.endsWith('.ts')) continue
    if (rel.includes('/tests/')) continue
    // 新增源文件时，同一包内应有相应测试文件被一起改动
    const marker = '/src/'
    const at = rel.indexOf(marker)
    if (at < 0) continue
    const pkg = rel.slice(0, at)
    const touchedTests = [...changed].some((f) => f.startsWith(`${pkg}/tests/`))
    if (!touchedTests) {
      findings.push(new Finding(
        'warn',
        rel,
        null,
        'test-not-touched',
        `改动了 ${pkg} 的源码但没动它的测试；若这是有意的，说明为什么`,
      ))
    }
  }
  return findings
}

/** 主流程。 */
function main() {
  const files = listFiles()
  const findings = []

  for (const rel of files) {
    const abs = resolve(ROOT, rel)
    if (!existsSync(abs)) continue
    const ext = extname(rel)
    if (!CODE_EXT.has(ext)) continue
    let text
    try {
      text = readFileSync(abs, 'utf8')
    } catch {
      continue
    }
    findings.push(...reviewFile(rel, text))
    findings.push(...reviewSource(rel, text))
  }

  findings.push(...reviewCoverage(files, (rel) => readFileSync(resolve(ROOT, rel), 'utf8')))

  const errors = findings.filter((f) => f.level === 'error')
  const warns = findings.filter((f) => f.level === 'warn')

  if (findings.length === 0) {
    console.log(`✓ 提交前审查通过（${files.length} 个文件，无发现）`)
    return
  }

  if (warns.length > 0) {
    console.log(`\n提示（不阻止提交，但请确认）：`)
    for (const f of warns) console.log(`  ${f}`)
  }
  if (errors.length > 0) {
    console.log(`\n必须修复：`)
    for (const f of errors) console.log(`  ${f}`)
    console.log(`\n共 ${errors.length} 个错误、${warns.length} 个提示。`)
    process.exitCode = 1
    return
  }
  console.log(`\n共 0 个错误、${warns.length} 个提示。`)
  if (VERBOSE) {
    console.log('\n需要语义判断的部分（设计、边界、契约）交给 skills/code-review/SKILL.md。')
  }
}

main()
