import { describe, expect, it } from 'vitest'
import {
  formatRaw,
  formatSummary,
  trimToByteBudget,
} from '../src/tools/read-log.ts'
import { summarizeLog } from '../src/extract/log-summary.ts'

describe('trimToByteBudget', () => {
  it('未超限时原样返回', () => {
    const result = trimToByteBudget('hello', 100)
    expect(result.text).toBe('hello')
    expect(result.truncated).toBe(false)
  })

  it('超限时保留尾部', () => {
    const result = trimToByteBudget('abcdefghij', 4)
    expect(result.text).toBe('ghij')
    expect(result.truncated).toBe(true)
  })

  it('不切断多字节字符', () => {
    // 每个汉字 3 字节；上限 4 字节放不下一个完整汉字。
    const result = trimToByteBudget('中文日志', 4)
    expect(Buffer.byteLength(result.text, 'utf8')).toBeLessThanOrEqual(4)
    expect(result.truncated).toBe(true)
    // 结果必须是合法 UTF-8，不能出现替换字符。
    expect(result.text).not.toContain('\uFFFD')
  })

  it('刚好等于上限时不截断', () => {
    const text = 'abcde'
    const result = trimToByteBudget(text, 5)
    expect(result.text).toBe(text)
    expect(result.truncated).toBe(false)
  })
})

describe('formatSummary', () => {
  const summary = summarizeLog(
    '2026-12-03T01:00:00 [error] upstream timed out\n2026-12-03T01:01:00 [info] ok',
    { truncatedInput: false, scannedBytes: 64 },
  )

  it('包含基础统计', () => {
    const text = formatSummary('/var/log/nginx/error.log', summary)
    expect(text).toContain('/var/log/nginx/error.log')
    expect(text).toContain('总行数 2')
  })

  it('列出错误聚类', () => {
    const text = formatSummary('/var/log/nginx/error.log', summary)
    expect(text).toContain('upstream timed out')
  })

  it('无错误时给出明确结论', () => {
    const clean = summarizeLog('[info] all good', { truncatedInput: false, scannedBytes: 10 })
    expect(formatSummary('/tmp/x.log', clean)).toContain('未发现错误行')
  })

  it('输入被截断时提示', () => {
    const truncated = summarizeLog('x', { truncatedInput: true, scannedBytes: 1 })
    expect(formatSummary('/tmp/x.log', truncated)).toContain('仅读尾部')
  })
})

describe('formatRaw', () => {
  it('带行号输出', () => {
    const text = formatRaw('/var/log/x.log', 10, ['first', 'second'], 100, false)
    expect(text).toContain('10\tfirst')
    expect(text).toContain('11\tsecond')
  })

  it('标出截断', () => {
    const text = formatRaw('/var/log/x.log', 1, ['a'], 1000, true)
    expect(text).toContain('已截断')
  })

  it('标题包含行范围', () => {
    const text = formatRaw('/var/log/x.log', 5, ['a', 'b'], 50, false)
    expect(text).toContain('第 5-6 行')
    expect(text).toContain('共 50 行')
  })
})
