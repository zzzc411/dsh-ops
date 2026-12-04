#!/usr/bin/env node
/**
 * 读 DSH 的会话文件（zstd 压缩的 jsonl），打印事件摘要。
 *
 * 容器里没有 zstd 命令，用 Node 内置的 zlib.zstdDecompressSync。
 * 用途：确认某个会话是不是巡检任务开的、里面发生了什么。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

const base = process.argv[2] ?? `${process.env.HOME ?? '/root'}/.dsh/sessions/--root-ops-workspace--`

// 默认取最新会话
const dirs = readdirSync(base)
  .map((name) => ({ name, at: statSync(join(base, name)).mtimeMs }))
  .sort((a, b) => b.at - a.at)
const target = process.argv[3] ?? dirs[0]?.name
if (target === undefined) {
  console.error('没有会话')
  process.exit(1)
}

const file = join(base, target, 'session.v4.jsonl.zstd')
let text
try {
  text = zstdDecompressSync(readFileSync(file)).toString('utf8')
} catch (error) {
  console.error(`解压失败：${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}

const lines = text.split('\n').filter((line) => line.trim() !== '')
console.log(`会话 ${target}：${lines.length} 个事件\n`)

for (const line of lines.slice(0, 30)) {
  let event
  try {
    event = JSON.parse(line)
  } catch {
    console.log('  <无法解析的行>')
    continue
  }
  const type = event.type ?? '(无 type)'
  const at = event.at ?? event.timestamp ?? ''
  // 只打印类型与一小段内容，避免刷屏
  let detail = ''
  const payload = event.payload ?? event.data
  if (payload !== undefined) {
    const str = JSON.stringify(payload)
    detail = str.length > 120 ? `${str.slice(0, 120)}…` : str
  }
  console.log(`  ${type.padEnd(18)} ${String(at).slice(0, 19)}  ${detail}`)
}
