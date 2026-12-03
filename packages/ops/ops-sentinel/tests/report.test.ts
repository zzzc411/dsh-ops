/**
 * 报告产出的纯函数测试。
 *
 * `ops_report` 是本插件唯一的写操作，所以这里只测"不碰 DSH 上下文"的那部分：
 * slug 生成、时间戳、Markdown 渲染、索引追加。工具的注册与参数校验错放
 * 在行为测试里，避免一个文件同时依赖假上下文和真文件系统。
 *
 * 两个关键约束值得单独钉住：
 * 1. `slugify` 的输入来自模型给的标题，是**不可信输入**——标题里带 `../` 时
 *    生成的 slug 不能逃出报告目录。
 * 2. 索引文件可能被外部写坏（截断、丢了表头），`appendIndexRow` 必须自我修复，
 *    否则当天的索引从此不可读。
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendIndexRow, dateStamp, renderReport, slugify, timeStamp } from '../src/tools/report.ts'
import type { Finding } from '../src/types.ts'

/**
 * 造一条 finding，只覆盖关心的字段。
 * @param severity - 严重程度。
 * @param title - 标题；同时作为证据与建议的前缀方便断言。
 * @returns 一条完整的 finding。
 */
function finding(severity: Finding['severity'], title: string): Finding {
  return { severity, title, evidence: `evidence for ${title}`, suggestion: `fix ${title}` }
}

describe('slugify', () => {
  it('正常英文标题转成小写连字符', () => {
    expect(slugify('Disk Almost Full On Web01')).toBe('disk-almost-full-on-web01')
  })

  it('折叠标点与多余分隔符', () => {
    expect(slugify('Redis:   high   fragmentation!!!')).toBe('redis-high-fragmentation')
  })

  it('去掉首尾连字符', () => {
    expect(slugify('...hello world...')).toBe('hello-world')
  })

  it('中文标题保留汉字', () => {
    // \p{L} 覆盖 CJK，中文不能被抹成空串。
    expect(slugify('磁盘空间不足')).toBe('磁盘空间不足')
  })

  it('中英混排只保留字词', () => {
    expect(slugify('Nginx 502 上游超时')).toBe('nginx-502-上游超时')
  })

  it('路径符号不能逃出报告目录', () => {
    // 输入是模型给的可信度最低的字段，`/` 与 `.` 必须被折叠成连字符。
    const slug = slugify('../../etc/passwd')
    expect(slug).toBe('etc-passwd')
    expect(slug).not.toContain('/')
    expect(slug).not.toContain('..')
  })

  it('绝对路径标题同样被折叠', () => {
    const slug = slugify('/var/log/nginx/error.log')
    expect(slug).toBe('var-log-nginx-error-log')
    expect(slug).not.toContain('/')
  })

  it('空标题回退到 report', () => {
    expect(slugify('')).toBe('report')
  })

  it('只有空白与标点的标题回退到 report', () => {
    expect(slugify('   ')).toBe('report')
    expect(slugify('///')).toBe('report')
    expect(slugify('!!!')).toBe('report')
  })

  it('超长标题截断到 60 字符', () => {
    expect(slugify('a'.repeat(200))).toHaveLength(60)
  })

  it('截断不会留下尾部连字符以外的问题（URL 安全）', () => {
    // 截断点可能正好落在连字符上，结果只要求非空且不含路径分隔符。
    const slug = slugify(`${'word '.repeat(40)}end`)
    expect(slug.length).toBeGreaterThan(0)
    expect(slug.length).toBeLessThanOrEqual(60)
    expect(slug).not.toContain('/')
    expect(slug).not.toContain(' ')
  })
})

describe('dateStamp', () => {
  it('年月日补零', () => {
    expect(dateStamp(new Date(2026, 0, 5))).toBe('2026-01-05')
  })

  it('两位数月份与日期不额外补零', () => {
    expect(dateStamp(new Date(2026, 11, 31))).toBe('2026-12-31')
  })

  it('用本地时区（与报告目录命名一致）', () => {
    const local = new Date(2026, 5, 1, 12, 0, 0)
    expect(dateStamp(local)).toBe('2026-06-01')
  })
})

describe('timeStamp', () => {
  it('时分秒补零', () => {
    expect(timeStamp(new Date(2026, 11, 3, 1, 2, 3))).toBe('01-02-03')
  })

  it('午夜是 00-00-00', () => {
    expect(timeStamp(new Date(2026, 11, 3, 0, 0, 0))).toBe('00-00-00')
  })

  it('两位数时分秒不额外补零', () => {
    expect(timeStamp(new Date(2026, 11, 3, 23, 59, 58))).toBe('23-59-58')
  })

  it('不含冒号（冒号在部分文件系统上不可用）', () => {
    expect(timeStamp(new Date(2026, 11, 3, 12, 34, 56))).not.toContain(':')
  })
})

describe('renderReport', () => {
  const now = new Date('2026-12-03T02:03:04.000Z')

  it('包含标题与 ISO 生成时间', () => {
    const text = renderReport('巡检报告', [], now)
    expect(text).toContain('# 巡检报告')
    expect(text).toContain('生成时间：2026-12-03T02:03:04.000Z')
  })

  it('空 findings 给出明确结论而不是空明细', () => {
    const text = renderReport('巡检报告', [], now)
    expect(text).toContain('本次巡检未发现问题。')
    expect(text).toContain('发现问题：0 个（P0 0 / P1 0 / P2 0 / P3 0）')
    expect(text).not.toContain('## 问题明细')
  })

  it('空 findings 也保留只读声明', () => {
    const text = renderReport('巡检报告', [], now)
    expect(text).toContain('本 agent 为只读模式，未对服务器做任何修改。')
  })

  it('摘要统计各严重程度的数量', () => {
    const text = renderReport('t', [
      finding('P1', 'a'),
      finding('P1', 'b'),
      finding('P3', 'c'),
    ], now)
    expect(text).toContain('发现问题：3 个（P0 0 / P1 2 / P2 0 / P3 1）')
  })

  it('按 P0 → P1 → P2 → P3 排序，与输入顺序无关', () => {
    const text = renderReport('t', [
      finding('P3', 'third'),
      finding('P1', 'first'),
      finding('P2', 'second'),
      finding('P0', 'zeroth'),
    ], now)
    const positions = ['zeroth', 'first', 'second', 'third'].map((name) => text.indexOf(`— ${name}`))
    expect(positions.every((p) => p > -1)).toBe(true)
    expect([...positions].sort((a, b) => a - b)).toEqual(positions)
  })

  it('同一严重程度保持输入顺序（稳定排序）', () => {
    const text = renderReport('t', [finding('P2', 'alpha'), finding('P2', 'beta')], now)
    expect(text.indexOf('— alpha')).toBeLessThan(text.indexOf('— beta'))
  })

  it('每条明细包含证据与建议', () => {
    const text = renderReport('t', [finding('P0', '数据库不可写')], now)
    expect(text).toContain('### P0 — 数据库不可写')
    expect(text).toContain('- 证据：evidence for 数据库不可写')
    expect(text).toContain('- 建议：fix 数据库不可写')
  })

  it('不修改传入的 findings 数组', () => {
    const input = [finding('P3', 'c'), finding('P0', 'a')]
    renderReport('t', input, now)
    expect(input.map((f) => f.severity)).toEqual(['P3', 'P0'])
  })

  it('接受 readonly 数组（契约允许传只读列表）', () => {
    const frozen: readonly Finding[] = Object.freeze([finding('P1', 'frozen')])
    expect(renderReport('t', frozen, now)).toContain('— frozen')
  })

  it('以只读声明收尾', () => {
    const text = renderReport('t', [finding('P2', 'x')], now)
    expect(text.trimEnd().endsWith('*本 agent 为只读模式，未对服务器做任何修改。*')).toBe(true)
  })
})

describe('appendIndexRow', () => {
  let dir: string
  let indexPath: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ops-report-'))
    indexPath = join(dir, 'index.md')
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('文件不存在时建表头并写入第一行', async () => {
    await appendIndexRow(indexPath, '| 01-02-03 | first | [a.md](./a.md) |\n')
    const text = readFileSync(indexPath, 'utf8')
    expect(text).toContain('# 巡检报告索引')
    expect(text).toContain('| 时间 | 标题 | 文件 |')
    expect(text).toContain('| --- | --- | --- |')
    expect(text).toContain('| 01-02-03 | first | [a.md](./a.md) |')
  })

  it('表头只出现一次', async () => {
    await appendIndexRow(indexPath, '| 01-02-03 | first | [a.md](./a.md) |\n')
    await appendIndexRow(indexPath, '| 01-02-04 | second | [b.md](./b.md) |\n')
    const text = readFileSync(indexPath, 'utf8')
    expect(text.split('# 巡检报告索引').length - 1).toBe(1)
    expect(text.split('| --- | --- | --- |').length - 1).toBe(1)
  })

  it('已存在时追加到末尾且保留原有行', async () => {
    await appendIndexRow(indexPath, '| 01-02-03 | first | [a.md](./a.md) |\n')
    await appendIndexRow(indexPath, '| 01-02-04 | second | [b.md](./b.md) |\n')
    const text = readFileSync(indexPath, 'utf8')
    expect(text.indexOf('| first |')).toBeLessThan(text.indexOf('| second |'))
    expect(text.endsWith('| 01-02-04 | second | [b.md](./b.md) |\n')).toBe(true)
  })

  it('文件被写坏（丢了表头）时补表头再追加', async () => {
    writeFileSync(indexPath, '| 01-02-03 | orphan | [a.md](./a.md) |\n', 'utf8')
    await appendIndexRow(indexPath, '| 01-02-04 | second | [b.md](./b.md) |\n')
    const text = readFileSync(indexPath, 'utf8')
    // 表头被补上，原有行不被丢弃，新行追加在最后。
    expect(text).toContain('# 巡检报告索引')
    expect(text).toContain('| --- | --- | --- |')
    expect(text).toContain('| 01-02-03 | orphan | [a.md](./a.md) |')
    expect(text.endsWith('| 01-02-04 | second | [b.md](./b.md) |\n')).toBe(true)
  })

  // 文件不以标题开头时（被外部写坏、或被别的东西占用），`appendIndexRow` 整体重写：
  // 表头放到最前，原内容保留在表头之后。这样 Markdown 的第一行始终是标题。
  it('文件被写坏时整体重写，表头在最前且原内容保留', async () => {
    writeFileSync(indexPath, '| 01-02-03 | orphan | [a.md](./a.md) |\n', 'utf8')
    await appendIndexRow(indexPath, '| 01-02-04 | second | [b.md](./b.md) |\n')
    const text = readFileSync(indexPath, 'utf8')
    expect(text.startsWith('# 巡检报告索引')).toBe(true)
    expect(text.indexOf('# 巡检报告索引')).toBeLessThan(text.indexOf('| orphan |'))
    expect(text).toContain('| orphan |')
    expect(text.trimEnd().endsWith('| 01-02-04 | second | [b.md](./b.md) |')).toBe(true)
  })

  it('文件内容为空时补表头', async () => {
    writeFileSync(indexPath, '', 'utf8')
    await appendIndexRow(indexPath, '| 01-02-03 | first | [a.md](./a.md) |\n')
    const text = readFileSync(indexPath, 'utf8')
    expect(text.startsWith('# 巡检报告索引')).toBe(true)
    expect(text).toContain('| first |')
  })

  it('多次追加保持文件可读（每次都以 # 开头）', async () => {
    for (let i = 0; i < 3; i += 1) {
      await appendIndexRow(indexPath, `| 01-02-0${i} | row${i} | [r${i}.md](./r${i}.md) |\n`)
    }
    const text = readFileSync(indexPath, 'utf8')
    expect(text.startsWith('# ')).toBe(true)
    for (let i = 0; i < 3; i += 1) expect(text).toContain(`| row${i} |`)
  })

  it('不会创建索引文件之外的东西', async () => {
    await appendIndexRow(indexPath, '| 01-02-03 | first | [a.md](./a.md) |\n')
    expect(existsSync(indexPath)).toBe(true)
    expect(existsSync(join(dir, 'a.md'))).toBe(false)
  })
})
