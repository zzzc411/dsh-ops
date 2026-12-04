#!/usr/bin/env node
/**
 * 打印 schedule.json 每个任务行的顶层键与关键字段。
 *
 * ScheduleTask 是 { record, target, status, ... } 的包装。dump 出 target 缺失
 * 就说明存储层丢字段，那是投递失败的直接原因。
 */
import { readFileSync } from 'node:fs'

const path = process.argv[2] ?? `${process.env.HOME ?? '/root'}/.dsh/storages/schedule.json`
const data = JSON.parse(readFileSync(path, 'utf8'))

for (const [id, row] of Object.entries(data.tables?.tasks ?? {})) {
  console.log(`任务 ${id}`)
  console.log(`  行级键: ${Object.keys(row).join(', ')}`)
  const target = row.target
  console.log(`  target: ${target === undefined ? '!! 缺失 !!' : JSON.stringify(target)}`)
  console.log(`  status: ${row.status ?? '!! 缺失 !!'}`)
  console.log(`  deliveryHistory: ${row.deliveryHistory === undefined ? '!! 缺失 !!' : `${row.deliveryHistory.records?.length ?? 0} 条`}`)
  const pending = row.pendingDelivery
  console.log(`  pendingDelivery: ${pending === undefined ? '(无)' : JSON.stringify(pending)}`)
  console.log('')
}
