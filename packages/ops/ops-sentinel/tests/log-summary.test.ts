import { describe, expect, it } from 'vitest'
import { extractTimestamp, isProblemLine, normalizeLine, summarizeLog } from '../src/extract/log-summary.ts'

describe('extractTimestamp', () => {
  it('识别 ISO 时间戳', () => {
    expect(extractTimestamp('2026-12-03T01:23:45.123Z [error] boom')).toBe('2026-12-03T01:23:45')
  })

  it('识别空格分隔的 ISO', () => {
    expect(extractTimestamp('2026-12-03 01:23:45 [error] boom')).toBe('2026-12-03 01:23:45')
  })

  it('识别 nginx access log 时间', () => {
    expect(extractTimestamp('10.0.0.1 - - [03/Dec/2026:01:23:45 +0800] "GET / HTTP/1.1" 502')).toBe(
      '03/Dec/2026:01:23:45',
    )
  })

  it('识别 syslog 时间', () => {
    expect(extractTimestamp('Dec  3 01:23:45 host app[123]: error')).toBe('Dec  3 01:23:45')
  })

  it('没有时间戳时返回 null', () => {
    expect(extractTimestamp('plain line without time')).toBeNull()
  })
})

describe('isProblemLine', () => {
  it('命中错误关键词', () => {
    expect(isProblemLine('upstream timed out')).toBe(true)
    expect(isProblemLine('connection refused')).toBe(true)
    expect(isProblemLine('Permission denied')).toBe(true)
    expect(isProblemLine('CRITICAL failure')).toBe(true)
  })

  it('命中可报告的状态码', () => {
    expect(isProblemLine('10.0.0.1 - - [03/Dec/2026:01:23:45 +0800] "GET / HTTP/1.1" 502 12')).toBe(true)
    expect(isProblemLine('status=503')).toBe(true)
  })

  it('2xx 与 3xx 不算问题', () => {
    expect(isProblemLine('10.0.0.1 - - [03/Dec/2026:01:23:45 +0800] "GET / HTTP/1.1" 200 12')).toBe(false)
    expect(isProblemLine('10.0.0.1 - - [03/Dec/2026:01:23:45 +0800] "GET / HTTP/1.1" 304 0')).toBe(false)
  })

  it('正常行不算问题', () => {
    expect(isProblemLine('server started on port 8080')).toBe(false)
  })
})

describe('normalizeLine', () => {
  it('把时间戳、IP、pid、端口抹掉', () => {
    const a = normalizeLine('2026-12-03T01:23:45 [error] 123#123 upstream timed out (110) to 10.0.0.5:8080')
    const b = normalizeLine('2026-12-03T09:99:99 [error] 999#999 upstream timed out (110) to 10.0.0.9:9090')
    expect(a).toBe(b)
    expect(a).toContain('<ts>')
    expect(a).toContain('<ip>')
    expect(a).toContain('<pid>')
  })

  it('不同错误产生不同的键', () => {
    expect(normalizeLine('error: disk full')).not.toBe(normalizeLine('error: permission denied'))
  })

  it('抹掉 UUID 与长数字', () => {
    const out = normalizeLine('req 550e8400-e29b-41d4-a716-446655440000 took 123456ms')
    expect(out).toContain('<uuid>')
    expect(out).toContain('<num>')
  })

  it('折叠空白', () => {
    expect(normalizeLine('a    b\t\tc')).toBe('a b c')
  })
})

describe('summarizeLog', () => {
  const log = [
    '2026-12-03T01:00:00 [error] 1#1 upstream timed out to 10.0.0.1:8080',
    '2026-12-03T01:01:00 [info] request handled',
    '2026-12-03T01:02:00 [error] 2#2 upstream timed out to 10.0.0.2:8080',
    '2026-12-03T01:03:00 [error] 3#3 connection refused',
    '10.0.0.1 - - [03/Dec/2026:01:04:00 +0800] "GET /api HTTP/1.1" 502 12',
  ].join('\n')

  it('统计总行数（跳过空行）', () => {
    expect(summarizeLog(log, { truncatedInput: false, scannedBytes: 100 }).totalLines).toBe(5)
  })

  it('把相同模式聚成一条', () => {
    const summary = summarizeLog(log, { truncatedInput: false, scannedBytes: 100 })
    const upstream = summary.errorClusters.find((c) => c.pattern.includes('upstream timed out'))
    expect(upstream?.count).toBe(2)
    expect(upstream?.firstLine).toBe(1)
  })

  it('按次数降序排列聚类', () => {
    const summary = summarizeLog(log, { truncatedInput: false, scannedBytes: 100 })
    expect(summary.errorClusters[0]?.count).toBeGreaterThanOrEqual(summary.errorClusters[1]?.count ?? 0)
  })

  it('统计 HTTP 状态码', () => {
    const summary = summarizeLog(log, { truncatedInput: false, scannedBytes: 100 })
    expect(summary.httpStatus['502']).toBe(1)
  })

  it('记录时间范围（跨格式按时刻比较）', () => {
    const summary = summarizeLog(log, { truncatedInput: false, scannedBytes: 100 })
    expect(summary.timeRange.earliest).toBe('2026-12-03T01:00:00')
    // 最后一行是 nginx access 格式的 01:04:00，晚于 01:03:00，所以是 latest。
    expect(summary.timeRange.latest).toBe('03/Dec/2026:01:04:00')
  })

  it('跨格式比较时刻而非字符串', () => {
    // nginx 行的 00:30:00 早于 ISO 行的 01:00:00，即使它出现在后面。
    const mixed = [
      '2026-12-03T01:00:00 [error] later',
      '10.0.0.1 - - [03/Dec/2026:00:30:00 +0800] "GET / HTTP/1.1" 500 1',
    ].join('\n')
    const summary = summarizeLog(mixed, { truncatedInput: false, scannedBytes: 100 })
    expect(summary.timeRange.earliest).toBe('03/Dec/2026:00:30:00')
    expect(summary.timeRange.latest).toBe('2026-12-03T01:00:00')
  })

  it('保留原始样本行', () => {
    const summary = summarizeLog(log, { truncatedInput: false, scannedBytes: 100 })
    expect(summary.errorClusters.some((c) => c.sample.includes('10.0.0.1:8080'))).toBe(true)
  })

  it('超长模式被截断', () => {
    const long = `error ${'x'.repeat(500)}`
    const summary = summarizeLog(long, { truncatedInput: false, scannedBytes: 100 })
    expect(summary.errorClusters[0]?.pattern.length).toBeLessThanOrEqual(201)
  })

  it('空文本返回零行', () => {
    const summary = summarizeLog('', { truncatedInput: false, scannedBytes: 0 })
    expect(summary.totalLines).toBe(0)
    expect(summary.errorClusters).toEqual([])
  })

  it('没有问题的日志产生空聚类', () => {
    const clean = '2026-12-03T01:00:00 [info] ok\n2026-12-03T01:01:00 [info] ok'
    const summary = summarizeLog(clean, { truncatedInput: false, scannedBytes: 50 })
    expect(summary.totalLines).toBe(2)
    expect(summary.errorClusters).toEqual([])
  })

  it('输入截断标记正确传递', () => {
    expect(summarizeLog(log, { truncatedInput: true, scannedBytes: 100 }).truncatedInput).toBe(true)
  })
})
