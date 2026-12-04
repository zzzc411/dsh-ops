#!/usr/bin/env node
/**
 * 打印 schedule.json 的完整结构，用于排查任务为何没有投递。
 *
 * 只读。任务记录的字段名在不同 DSH 版本间有差异，所以平铺打印而不是假设固定形状。
 */
import { readFileSync } from 'node:fs'

const path = process.argv[2] ?? `${process.env.HOME ?? '/root'}/.dsh/storages/schedule.json`
const data = JSON.parse(readFileSync(path, 'utf8'))

console.log('顶层键：', Object.keys(data))
console.log('tables 的键：', Object.keys(data.tables ?? {}))

for (const [tableName, table] of Object.entries(data.tables ?? {})) {
  const rows = Object.values(table)
  console.log(`\n表 ${tableName}：${rows.length} 行`)
  for (const row of rows) {
    const record = row.record ?? row
    console.log('  记录字段：', Object.keys(record).join(', '))
    for (const [key, value] of Object.entries(record)) {
      if (key === 'prompt') {
        console.log(`    ${key}: <${String(value).length} 字符>`)
        continue
      }
      const text = typeof value === 'object' ? JSON.stringify(value) : String(value)
      console.log(`    ${key}: ${text.slice(0, 160)}`)
    }
  }
}
