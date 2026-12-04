#!/usr/bin/env node
/**
 * 读 DSH 的 schedule.json，报告任务状态与下一次触发时刻。
 *
 * 用于确认定时是否真的在跑：status 必须是 active，scheduledAt 必须已经过去
 * 且会话列表里出现了新会话。只读，不改任何东西。
 */
import { readFileSync, existsSync } from 'node:fs'

const path = process.argv[2] ?? `${process.env.HOME ?? '/root'}/.dsh/storages/schedule.json`

if (!existsSync(path)) {
  console.error(`不存在：${path}`)
  process.exit(1)
}

const data = JSON.parse(readFileSync(path, 'utf8'))
// 存储格式是 `tables.tasks` 这个对象（key 是 task id，value 包一层 record），
// 不是平铺数组。旧版本可能不同，两种都接受。
const table = data.tables?.tasks
const tasks = table === undefined
  ? (Array.isArray(data.tasks) ? data.tasks : [])
  : Object.values(table).map((entry) => entry.record ?? entry)
const now = Date.now()

if (tasks.length === 0) {
  console.log('没有任务')
  process.exit(0)
}

console.log(`共 ${tasks.length} 个任务，现在 ${new Date(now).toISOString()}`)
for (const task of tasks) {
  const scheduled = task.scheduledAt === undefined ? null : Date.parse(task.scheduledAt)
  const overdue = scheduled === null ? null : scheduled <= now
  console.log('')
  console.log(`  title        ${task.title}`)
  console.log(`  status       ${task.status}`)
  console.log(`  scheduledAt  ${task.scheduledAt ?? '(无)'}${overdue === true ? '  ← 已过期未执行' : ''}`)
  console.log(`  updatedAt    ${task.updatedAt ?? '(无)'}`)
  console.log(`  target       ${task.target === undefined ? '(无)' : task.target.kind}`)
  console.log(`  lastDelivery ${task.lastDelivery === undefined ? '从未' : JSON.stringify(task.lastDelivery)}`)
  console.log(`  involved     ${Array.isArray(task.involvedSessionIds) ? task.involvedSessionIds.length : 0} 个会话`)
}
