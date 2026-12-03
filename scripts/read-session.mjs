#!/usr/bin/env node
/**
 * 读取 DSH 会话日志（session.v4.jsonl.zstd），打印末尾事件。
 *
 * 不依赖 zstd 命令行：优先用 node:zlib 的 zstd 支持（Node 22+），
 * 不支持时退化为直接按行读（未压缩的情况）。
 */
import { readFileSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'

const file = process.argv[2]
const tailCount = Number(process.argv[3] ?? 20)
if (file === undefined) {
  console.error('用法：node scripts/read-session.mjs <路径> [末尾条数]')
  process.exit(2)
}

const raw = readFileSync(file)
let text
try {
  text = zstdDecompressSync(raw).toString('utf8')
} catch {
  text = raw.toString('utf8')
}

const lines = text.split('\n').filter((line) => line.trim() !== '')
console.log(`事件数：${lines.length}\n`)

// 统计事件类型
const types = new Map()
for (const line of lines) {
  try {
    const event = JSON.parse(line)
    const type = String(event.type ?? '(no type)')
    types.set(type, (types.get(type) ?? 0) + 1)
  } catch {
    // 忽略无法解析的行
  }
}
console.log('事件类型分布（前 12）：')
for (const [type, count] of [...types.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
  console.log(`  ${type}: ${count}`)
}

console.log(`\n最后 ${tailCount} 条事件的类型与摘要：`)
for (const line of lines.slice(-tailCount)) {
  try {
    const event = JSON.parse(line)
    const data = event.data ?? {}
    let summary = ''
    if (typeof data.reason === 'string') summary = `reason=${data.reason}`
    else if (typeof data.message === 'string') summary = data.message.slice(0, 120)
    else if (typeof data.name === 'string') summary = `tool=${data.name}`
    else if (Array.isArray(data.content)) {
      const first = data.content.find((c) => c.type === 'text')
      if (first !== undefined) summary = String(first.text).slice(0, 120)
    }
    console.log(`  ${event.type} ${summary}`.trimEnd())
  } catch {
    // 跳过
  }
}
