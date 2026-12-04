#!/usr/bin/env node
/**
 * 读 schedule.json 的行级字段，报告投递历史。
 *
 * 之前的版本读错了层级：lastDelivery / target / status 在行上，不在 record 里。
 * 投递历史在 deliveryHistory.records。
 */
import { readFileSync } from 'node:fs'

const path = process.argv[2] ?? `${process.env.HOME ?? '/root'}/.dsh/storages/schedule.json`
const data = JSON.parse(readFileSync(path, 'utf8'))

for (const [id, row] of Object.entries(data.tables?.tasks ?? {})) {
  console.log(`任务 ${row.record.title}（${id}）`)
  console.log(`  status: ${row.status}`)
  console.log(`  target: ${JSON.stringify(row.target)}`)
  const receipt = row.lastDelivery
  console.log(`  lastDelivery: ${receipt === undefined ? '从未' : JSON.stringify(receipt)}`)
  const history = row.deliveryHistory?.records ?? []
  console.log(`  投递历史：${history.length} 条`)
  for (const item of history.slice(-5)) {
    console.log(`    ${JSON.stringify(item).slice(0, 220)}`)
  }
  console.log('')
}
