#!/usr/bin/env node
/**
 * 从云端采集服务器事实，生成 dsh-ops 需要的部署画像。
 *
 * 产出不含任何主机地址或凭据：只保留规格、组件版本、内存预算，
 * 供 AGENTS.md 与部署文档引用。
 *
 * 用法：
 *   ssh <user>@<host> 'sh -s' < scripts/collect-cloud-facts.sh > facts.json
 *   node scripts/make-cloud-profile.mjs facts.json
 */
import { readFileSync } from 'node:fs'

/**
 * 读取采集结果。
 *
 * PowerShell 的 `>` 重定向默认写 UTF-16LE（带 BOM），而 ssh 输出是 UTF-8；
 * 这里两种都接受，否则在 Windows 上采集会静默得到空字段。
 * @param path - 文件路径，`-` 表示 stdin。
 * @returns 解码后的文本。
 */
function readFacts(path) {
  const buf = path === '-'
    ? readFileSync(0)
    : readFileSync(path)
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.slice(2).toString('utf16le')
  }
  return buf.toString('utf8')
}

const raw = readFacts(process.argv[2] ?? '-')

/** 从 `key=value` 行里取值。 */
const facts = {}
for (const line of raw.split('\n')) {
  const m = /^([A-Z_]+)=(.*)$/.exec(line.trim())
  if (m !== null) facts[m[1]] = m[2]
}

console.log(JSON.stringify({
  os: facts.OS ?? '(未知)',
  cpu: facts.CPU ?? '?',
  memoryTotalMb: Number(facts.MEM_TOTAL_MB ?? 0),
  memoryAvailableMb: Number(facts.MEM_AVAILABLE_MB ?? 0),
  swapTotalMb: Number(facts.SWAP_TOTAL_MB ?? 0),
  swapUsedMb: Number(facts.SWAP_USED_MB ?? 0),
  diskTotal: facts.DISK_TOTAL ?? '?',
  diskAvail: facts.DISK_AVAIL ?? '?',
  node: facts.NODE ?? '(未安装)',
  java: facts.JAVA ?? '(未安装)',
  nginx: facts.NGINX ?? '?',
  containers: Number(facts.CONTAINERS ?? 0),
  javaProcesses: Number(facts.JAVA_PROCS ?? 0),
  buildcloudSize: facts.BUILDCLOUD_SIZE ?? '?',
}, null, 2))
