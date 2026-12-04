#!/usr/bin/env node
/**
 * 文档一致性检查。
 *
 * 检查三件事：
 * 1. 所有 Markdown 文件里的相对链接目标存在（死链检测）；
 * 2. 每个 Agent Note 都有必需章节（Problem / Alternatives considered）；
 * 3. scope-and-boundaries.md 里链接的 Agent Note 都存在。
 *
 * 不需要任何依赖，用 Node 内置模块实现。
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join, dirname, resolve, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** 需要扫描 Markdown 的目录与文件。 */
const MARKDOWN_ROOTS = ['README.md', 'AGENTS.md', 'docs', '.agents', 'packages', 'deploy', 'skills']

/** 相对链接的正则：捕获 `[text](target)` 中的 target。 */
const LINK_RE = /\[([^\]]*)\]\(([^)\s]+)\)/g

/** 收集所有 Markdown 文件。 */
function collectMarkdown(paths) {
  const out = []
  for (const p of paths) {
    const abs = join(ROOT, p)
    if (!existsSync(abs)) continue
    const st = statSync(abs)
    if (st.isFile() && p.endsWith('.md')) {
      out.push(abs)
      continue
    }
    if (!st.isDirectory()) continue
    for (const entry of readdirSync(abs)) {
      out.push(...collectMarkdown([join(p, entry)]))
    }
  }
  return out
}

/** 判断链接是否为外部链接或锚点。 */
function isExternal(target) {
  return (
    target.startsWith('http://') ||
    target.startsWith('https://') ||
    target.startsWith('mailto:') ||
    target.startsWith('#')
  )
}

/** 去掉链接中的锚点部分。 */
function stripAnchor(target) {
  const i = target.indexOf('#')
  return i === -1 ? target : target.slice(0, i)
}

/** 检查死链。 */
function checkLinks(files) {
  const errors = []
  for (const file of files) {
    const content = readFileSync(file, 'utf8')
    const lines = content.split('\n')
    lines.forEach((line, idx) => {
      for (const m of line.matchAll(LINK_RE)) {
        const target = m[2]
        if (isExternal(target)) continue
        const path = stripAnchor(target)
        if (path === '') continue
        const abs = resolve(dirname(file), path)
        if (!existsSync(abs)) {
          errors.push(
            `${relative(ROOT, file)}:${idx + 1} 死链 → ${target}`,
          )
        }
      }
    })
  }
  return errors
}

/** Agent Note 必需章节。 */
const REQUIRED_SECTIONS = [
  { re: /^## Problem\s*$/m, name: '## Problem' },
  { re: /^## Alternatives considered\s*$/m, name: '## Alternatives considered' },
]

/** 检查 Agent Note 格式。 */
function checkAgentNotes() {
  const errors = []
  const notesRoot = join(ROOT, '.agents', 'notes')
  if (!existsSync(notesRoot)) return errors
  for (const lifecycle of ['proposed', 'implemented', 'rejected']) {
    const dir = join(notesRoot, lifecycle)
    if (!existsSync(dir)) continue
    for (const cls of readdirSync(dir)) {
      const clsDir = join(dir, cls)
      if (!statSync(clsDir).isDirectory()) continue
      for (const name of readdirSync(clsDir)) {
        if (!name.endsWith('.md')) continue
        const file = join(clsDir, name)
        const content = readFileSync(file, 'utf8')
        const rel = relative(ROOT, file)
        // 前三行必须是标题、空行、Status:
        const lines = content.split('\n')
        if (!lines[0]?.startsWith('# Agent Note: ')) {
          errors.push(`${rel}: 第一行必须是 "# Agent Note: <标题>"`)
        }
        if (!/^Status: (proposed|implemented|rejected — .+)$/.test(lines[2] ?? '')) {
          errors.push(`${rel}: 第三行必须是合法的 Status 行`)
        }
        for (const sec of REQUIRED_SECTIONS) {
          if (!sec.re.test(content)) {
            errors.push(`${rel}: 缺少章节 ${sec.name}`)
          }
        }
      }
    }
  }
  return errors
}

/** 主流程。 */
function main() {
  const files = collectMarkdown(MARKDOWN_ROOTS)
  const linkErrors = checkLinks(files)
  const noteErrors = checkAgentNotes()
  const errors = [...linkErrors, ...noteErrors]

  if (errors.length === 0) {
    console.log(`✓ 文档检查通过（${files.length} 个 Markdown 文件）`)
    return
  }
  console.error(`✗ 发现 ${errors.length} 个问题：\n`)
  for (const e of errors) console.error(`  ${e}`)
  process.exitCode = 1
}

main()
