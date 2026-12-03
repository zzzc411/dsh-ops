#!/usr/bin/env node
/**
 * 打印某个会话里所有 assistant/attempt 与 turn/end 的详细信息。
 *
 * 用来回答"turn 为什么失败了"：attempt 带着终局失败码，turn/end 带着判别联合的 reason。
 */
import { readFileSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'

const file = process.argv[2]
if (file === undefined) {
  console.error('用法：node scripts/read-attempts.mjs <会话文件>')
  process.exit(2)
}

const raw = readFileSync(file)
let text
try {
  text = zstdDecompressSync(raw).toString('utf8')
} catch {
  text = raw.toString('utf8')
}

for (const line of text.split('\n')) {
  if (line.trim() === '') continue
  let event
  try {
    event = JSON.parse(line)
  } catch {
    continue
  }
  if (event.type !== 'assistant/attempt' && event.type !== 'turn/end') continue
  console.log(`\n=== ${event.type} (seq ${event.seq ?? '?'}) ===`)
  console.log(JSON.stringify(event.data, null, 2).slice(0, 1600))
}
