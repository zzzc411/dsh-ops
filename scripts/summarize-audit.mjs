#!/usr/bin/env node
/**
 * 汇总审计表：每个工具被调用了多少次、成功率、耗时分布。
 *
 * 用于验证一次巡检里实际发生了什么，而不是只看模型的自述。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const DIR = process.argv[2] ?? '/var/dsh-ops/workspace/audit'

const files = readdirSync(DIR).filter((name) => name.endsWith('.jsonl'))
const entries = []
for (const file of files) {
  for (const line of readFileSync(join(DIR, file), 'utf8').split('\n')) {
    if (line.trim() === '') continue
    try {
      entries.push(JSON.parse(line))
    } catch {
      // 审计表被并发写坏的一行；跳过，不影响统计。
    }
  }
}

if (entries.length === 0) {
  console.log('审计表为空')
  process.exit(0)
}

const stats = new Map()
for (const entry of entries) {
  const current = stats.get(entry.tool) ?? { count: 0, errors: 0, durations: [] }
  current.count += 1
  if (entry.isError === true) current.errors += 1
  if (typeof entry.durationMs === 'number') current.durations.push(entry.durationMs)
  stats.set(entry.tool, current)
}

console.log(`审计条目 ${entries.length} 条，来自 ${files.join(', ')}\n`)
console.log('工具'.padEnd(24) + '次数  失败  有耗时  中位耗时')
for (const [tool, value] of [...stats.entries()].sort((a, b) => b[1].count - a[1].count)) {
  const sorted = [...value.durations].sort((a, b) => a - b)
  const median = sorted.length === 0 ? '-' : String(sorted[Math.floor(sorted.length / 2)])
  console.log(
    tool.padEnd(24) +
    String(value.count).padEnd(6) +
    String(value.errors).padEnd(6) +
    String(value.durations.length).padEnd(8) +
    `${median}ms`,
  )
}

// 子代理是否绕过 ops 工具用了 bash。
const bashUses = entries.filter((e) => e.tool === 'bash' || e.tool === 'pwsh')
console.log(`\nbash/pwsh 调用 ${bashUses.length} 次`)
for (const use of bashUses.slice(0, 5)) {
  const args = String(use.args ?? '')
  console.log('  ' + (args.length > 120 ? `${args.slice(0, 120)}…` : args))
}
