import { describe, expect, it } from 'vitest'
import {
  deserializeTraces,
  filterTracesByWindow,
  mergeTraces,
  parseTimeExpression,
  serializeTraces,
} from '../src/extract/trace-store.ts'
import { parseAgentLog } from '../src/adapters/agent-log.ts'

const NOW = new Date('2026-12-04T10:00:00.000Z')

/** 造两条链路：一条成功一条失败。 */
const SAMPLE = [
  '2026-12-04 09:00:00.000 [t] INFO  c.X:1 - [agent][开始] traceId=ok-1 question=如何申领 userId=7 sessionId=1',
  '2026-12-04 09:00:01.000 [t] INFO  c.X:2 - [agent][结束] traceId=ok-1 迭代=2 有最终回答',
  '2026-12-04 09:30:00.000 [t] INFO  c.X:1 - [agent][开始] traceId=bad-1 question=库存 userId=8 sessionId=2',
  '2026-12-04 09:30:02.000 [t] WARN c.X:3 - [agent][达到迭代上限] traceId=bad-1 iterations=5',
].join('\n')

describe('parseTimeExpression', () => {
  it('解析相对小时', () => {
    expect(parseTimeExpression('24h', NOW)).toBe(NOW.getTime() - 24 * 3_600_000)
  })

  it('解析相对分钟与天', () => {
    expect(parseTimeExpression('30m', NOW)).toBe(NOW.getTime() - 30 * 60_000)
    expect(parseTimeExpression('7d', NOW)).toBe(NOW.getTime() - 7 * 86_400_000)
  })

  it('解析纯数字为毫秒时间戳', () => {
    expect(parseTimeExpression('1700000000000', NOW)).toBe(1_700_000_000_000)
  })

  it('解析 ISO 时间串', () => {
    expect(parseTimeExpression('2026-12-04T00:00:00Z', NOW)).toBe(Date.parse('2026-12-04T00:00:00Z'))
  })

  it('无法解析时返回 null', () => {
    expect(parseTimeExpression('', NOW)).toBeNull()
    expect(parseTimeExpression('garbage', NOW)).toBeNull()
  })

  it('大小写与空格不敏感', () => {
    expect(parseTimeExpression(' 24H ', NOW)).toBe(NOW.getTime() - 24 * 3_600_000)
  })
})

describe('filterTracesByWindow', () => {
  const { traces } = parseAgentLog(SAMPLE)

  it('省略窗口时返回全部', () => {
    expect(filterTracesByWindow(traces)).toHaveLength(2)
  })

  it('只保留落在窗口内的链路', () => {
    // 注意：parseLine 把不带时区的日志时间按**本地时区**解释，
    // 所以窗口也要按本地时间构造，否则在 UTC+8 环境下会差 8 小时。
    const start = new Date(2026, 11, 4, 8, 59, 0).getTime()
    const end = new Date(2026, 11, 4, 9, 10, 0).getTime()
    const filtered = filterTracesByWindow(traces, { from: start, to: end })
    expect(filtered.map((t) => t.traceId)).toEqual(['ok-1'])
  })

  it('窗口左闭右开', () => {
    const endedAt = Date.parse(traces[0]!.endedAt!)
    // to 恰好等于 endedAt 时不含
    const excluded = filterTracesByWindow(traces, { from: endedAt - 1000, to: endedAt })
    expect(excluded).toHaveLength(0)
    // from 恰好等于 endedAt 时含
    const included = filterTracesByWindow(traces, { from: endedAt, to: endedAt + 1000 })
    expect(included).toHaveLength(1)
  })

  it('用结束时间判断归属', () => {
    const bad = traces.find((t) => t.traceId === 'bad-1')!
    const at = Date.parse(bad.endedAt!)
    expect(filterTracesByWindow(traces, { from: at, to: at + 1 }).map((t) => t.traceId)).toEqual(['bad-1'])
  })
})

describe('serializeTraces / deserializeTraces', () => {
  const { traces } = parseAgentLog(SAMPLE)

  it('往返一致', () => {
    const text = serializeTraces(traces, NOW)
    const back = deserializeTraces(text)
    expect(back.traces).toHaveLength(2)
    expect(back.traces[0]!.traceId).toBe('ok-1')
    expect(back.traces[0]!.iterations).toBe(2)
    expect(back.badLines).toBe(0)
  })

  it('每行一个 JSON 对象', () => {
    const lines = serializeTraces(traces, NOW).trimEnd().split('\n')
    expect(lines).toHaveLength(2)
    for (const line of lines) expect(() => JSON.parse(line)).not.toThrow()
  })

  it('问题被截断到 100 字符', () => {
    const long = {
      ...traces[0]!,
      question: 'x'.repeat(500),
    }
    const back = deserializeTraces(serializeTraces([long], NOW))
    expect(back.traces[0]!.question!.length).toBe(100)
  })

  it('空列表产生空字符串', () => {
    expect(serializeTraces([], NOW)).toBe('')
  })

  it('单行损坏时跳过并计数，不整体失败', () => {
    const text = `${serializeTraces(traces, NOW)}{broken json}\n`
    const back = deserializeTraces(text)
    expect(back.traces).toHaveLength(2)
    expect(back.badLines).toBe(1)
  })

  it('缺少 trace 字段的行计为损坏', () => {
    const back = deserializeTraces('{"at":"2026-12-04T10:00:00Z"}\n')
    expect(back.traces).toHaveLength(0)
    expect(back.badLines).toBe(1)
  })
})

describe('mergeTraces', () => {
  it('同一 traceId 取信息更全的那条', () => {
    const partial = {
      traceId: 'dup',
      startedAt: '2026-12-04T09:00:00.000Z',
      endedAt: null,
      durationMs: null,
      question: 'q',
      userId: null,
      sessionId: null,
      iterations: null,
      hitIterationLimit: false,
      hasAnswer: false,
      errored: false,
      promptTokens: null,
      completionTokens: null,
      tools: [],
      toolErrors: 0,
      failoverCount: 0,
      budgetBlocked: false,
    }
    const fuller = {
      ...partial,
      endedAt: '2026-12-04T09:00:02.000Z',
      durationMs: 2000,
      iterations: 3,
      hasAnswer: true,
      tools: ['knowledge_search'],
    }
    const merged = mergeTraces([[partial], [fuller]])
    expect(merged).toHaveLength(1)
    expect(merged[0]!.iterations).toBe(3)
    expect(merged[0]!.hasAnswer).toBe(true)
    expect(merged[0]!.durationMs).toBe(2000)
    expect(merged[0]!.tools).toEqual(['knowledge_search'])
  })

  it('不同 traceId 各自保留', () => {
    const { traces } = parseAgentLog(SAMPLE)
    expect(mergeTraces([traces])).toHaveLength(2)
  })

  it('布尔量取或，计数取大', () => {
    const { traces } = parseAgentLog(SAMPLE)
    const bad = traces.find((t) => t.traceId === 'bad-1')!
    const merged = mergeTraces([[bad], [{ ...bad, budgetBlocked: true, toolErrors: 3 }]])
    expect(merged[0]!.budgetBlocked).toBe(true)
    expect(merged[0]!.toolErrors).toBe(3)
    expect(merged[0]!.hitIterationLimit).toBe(true)
  })

  it('工具列表去重合并', () => {
    const base = parseAgentLog(SAMPLE).traces[0]!
    const merged = mergeTraces([[{ ...base, tools: ['a', 'b'] }], [{ ...base, tools: ['b', 'c'] }]])
    expect(merged[0]!.tools).toEqual(['a', 'b', 'c'])
  })
})
