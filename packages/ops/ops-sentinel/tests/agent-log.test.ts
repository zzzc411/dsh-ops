import { describe, expect, it } from 'vitest'
import {
  parseAgentLog,
  parseLine,
  summarizeTraces,
  toIsoTime,
} from '../src/adapters/agent-log.ts'

/**
 * 样本按 `buildcloud-module-ai` 的真实日志格式构造：
 * logback 的 FILE_LOG_PATTERN 是
 *   %d{yyyy-MM-dd HH:mm:ss.SSS} [%thread] %-5level %logger{50}:%L - %msg
 * 消息体来自 AgentLoopService / QaController 里实际打的那几行。
 */
const SAMPLE = [
  '2026-12-04 10:00:00.100 [http-nio-48087-exec-1] INFO  c.b.ai.service.agent.AgentLoopService:112 - [agent][开始] traceId=aaa-111 question=如何申领材料 userId=7 sessionId=42',
  '2026-12-04 10:00:00.150 [http-nio-48087-exec-1] INFO  c.b.ai.service.agent.AgentLoopService:131 - [agent][已加载短期记忆 4 条] traceId=aaa-111',
  '2026-12-04 10:00:00.200 [http-nio-48087-exec-1] INFO  c.b.ai.service.agent.AgentLoopService:167 - [agent][迭代 1] traceId=aaa-111 messages=5 tools=2',
  '2026-12-04 10:00:00.900 [http-nio-48087-exec-1] INFO  c.b.ai.service.agent.tool.ToolRegistry:52 - [KnowledgeSearchTool][query=申领 refs=3] traceId=aaa-111',
  '2026-12-04 10:00:01.300 [http-nio-48087-exec-1] INFO  c.b.ai.service.agent.AgentLoopService:167 - [agent][迭代 2] traceId=aaa-111 messages=7 tools=2',
  '2026-12-04 10:00:01.800 [http-nio-48087-exec-1] INFO  c.b.ai.service.agent.AgentLoopService:181 - [agent][结束] traceId=aaa-111 迭代=2 有最终回答',
  '2026-12-04 10:00:02.000 [http-nio-48087-exec-1] INFO  c.b.ai.controller.admin.qa.QaController:240 - [agentAsk][完成] traceId=aaa-111 迭代=2 工具=1 耗时=1900ms tokens=1200',
  '2026-12-04 10:00:03.000 [http-nio-48087-exec-2] INFO  c.b.ai.service.agent.AgentLoopService:112 - [agent][开始] traceId=bbb-222 question=库存查询 userId=8 sessionId=43',
  '2026-12-04 10:00:03.100 [http-nio-48087-exec-2] INFO  c.b.ai.service.agent.AgentLoopService:167 - [agent][迭代 1] traceId=bbb-222 messages=3 tools=2',
  '2026-12-04 10:00:03.500 [http-nio-48087-exec-2] WARN  c.b.ai.service.chat.ChatServiceFailover:151 - [failover][使用备供应商] provider=qwen model=qwen-plus',
  '2026-12-04 10:00:04.000 [http-nio-48087-exec-2] WARN  c.b.ai.service.agent.AgentLoopService:243 - [agent][工具执行异常] tool=knowledge_search',
  '2026-12-04 10:00:04.500 [http-nio-48087-exec-2] WARN  c.b.ai.service.agent.AgentLoopService:211 - [agent][达到迭代上限] traceId=bbb-222 iterations=5',
  '2026-12-04 10:00:05.000 [http-nio-48087-exec-3] ERROR c.b.ai.service.cost.TokenUsageService:144 - [checkBudget][预算熔断] userId=9 used=100%',
  '2026-12-04 10:00:06.000 [main] ERROR c.a.nacos.common.notify.NotifyCenter:116 - 连接注册中心失败',
  '\tat com.alibaba.nacos.common.notify.DefaultPublisher.run(DefaultPublisher.java:95)',
].join('\n')

describe('toIsoTime', () => {
  it('把 Java 时间戳转成 ISO 并保留毫秒', () => {
    const iso = toIsoTime('2026-12-04 10:00:00.123')
    expect(iso).not.toBeNull()
    expect(iso).toContain('T')
    // 毫秒必须保留，否则耗时全是 0
    expect(iso).toMatch(/\.\d{3}Z$/)
  })

  it('格式不符返回 null', () => {
    expect(toIsoTime('2026/12/04')).toBeNull()
    expect(toIsoTime('garbage')).toBeNull()
  })
})

describe('parseLine', () => {
  it('拆出时间、线程、级别、logger 与消息', () => {
    const line = parseLine(SAMPLE.split('\n')[0]!)
    expect(line.level).toBe('INFO')
    expect(line.thread).toBe('http-nio-48087-exec-1')
    expect(line.logger).toBe('c.b.ai.service.agent.AgentLoopService')
    expect(line.marker).toBe('[agent][开始]')
  })

  it('提取 key=value 字段', () => {
    const line = parseLine(SAMPLE.split('\n')[0]!)
    expect(line.fields['traceId']).toBe('aaa-111')
    expect(line.fields['userId']).toBe('7')
    expect(line.fields['sessionId']).toBe('42')
  })

  it('去掉控制台 ANSI 颜色码', () => {
    const colored = '2026-12-04 10:00:00.100 [t] \u001b[1;31mERROR\u001b[0;39m c.X:1 - boom'
    const line = parseLine(colored)
    expect(line.level).toBe('ERROR')
    expect(line.message).toBe('boom')
  })

  it('堆栈行不当作日志行解析', () => {
    const line = parseLine('\tat com.example.Foo.bar(Foo.java:1)')
    expect(line.timestamp).toBeNull()
    expect(line.level).toBeNull()
  })

  it('把握不到格式的行仍返回消息体', () => {
    const line = parseLine('随便一行没有前缀的话')
    expect(line.message).toBe('随便一行没有前缀的话')
    expect(line.marker).toBeNull()
  })
})

describe('parseAgentLog', () => {
  const result = parseAgentLog(SAMPLE)

  it('按 traceId 聚成两条链路', () => {
    expect(result.traces).toHaveLength(2)
    expect(result.traces.map((t) => t.traceId)).toEqual(['aaa-111', 'bbb-222'])
  })

  it('成功链路记录问题、迭代与 token', () => {
    const ok = result.traces[0]!
    expect(ok.question).toBe('如何申领材料')
    expect(ok.userId).toBe('7')
    expect(ok.hasAnswer).toBe(true)
    expect(ok.iterations).toBe(2)
    expect(ok.promptTokens).toBe(1200)
    expect(ok.errored).toBe(false)
    expect(ok.hitIterationLimit).toBe(false)
  })

  it('从标记里读迭代次数（数字在方括号内，不是 key=value）', () => {
    const failing = result.traces[1]!
    expect(failing.iterations).toBe(5)
  })

  it('识别迭代上限', () => {
    expect(result.traces[1]!.hitIterationLimit).toBe(true)
    expect(result.traces[1]!.hasAnswer).toBe(false)
  })

  // 真实日志里 `[agent][工具执行异常]` 与 `[failover]` 都不打 traceId，
  // 所以它们归不到某一次问答。如实收进 untracedSignals 而不是硬塞给某条链路。
  it('无 traceId 的工具异常与 failover 归到 untracedSignals', () => {
    const messages = result.untracedSignals.map((l) => l.message)
    expect(messages.some((m) => m.includes('工具执行异常'))).toBe(true)
    expect(messages.some((m) => m.includes('failover'))).toBe(true)
  })

  it('有 traceId 时工具异常照常计入该链路', () => {
    const withTrace = [
      '2026-12-04 10:00:00.000 [t1] INFO  c.X:1 - [agent][开始] traceId=t-1 question=q',
      '2026-12-04 10:00:00.500 [t1] WARN  c.X:2 - [agent][工具执行异常] traceId=t-1 tool=knowledge_search',
      '2026-12-04 10:00:01.000 [t1] INFO  c.X:3 - [agent][结束] traceId=t-1 迭代=1 有最终回答',
    ].join('\n')
    const parsed = parseAgentLog(withTrace)
    expect(parsed.traces[0]!.toolErrors).toBe(1)
    expect(parsed.traces[0]!.tools).toContain('knowledge_search')
  })

  it('算链路时长', () => {
    const ok = result.traces[0]!
    expect(ok.durationMs).toBe(1900)
  })

  it('有 traceId 时 failover 计入该链路', () => {
    const withTrace = [
      '2026-12-04 10:00:00.000 [t1] INFO  c.X:1 - [agent][开始] traceId=f-1 question=q',
      '2026-12-04 10:00:00.500 [t1] WARN  c.A:2 - [failover][使用备供应商] traceId=f-1 provider=qwen',
    ].join('\n')
    expect(parseAgentLog(withTrace).traces[0]!.failoverCount).toBe(1)
  })

  it('没有 traceId 的错误单独收集，堆栈不混进来', () => {
    expect(result.orphanErrors).toHaveLength(1)
    expect(result.orphanErrors[0]!.message).toContain('连接注册中心失败')
  })

  it('空输入返回空结果', () => {
    const empty = parseAgentLog('')
    expect(empty.lines).toHaveLength(0)
    expect(empty.traces).toHaveLength(0)
  })

  it('同一 traceId 的行不因线程不同而分裂', () => {
    const crossThread = [
      '2026-12-04 10:00:00.000 [t1] INFO  c.X:1 - [agent][开始] traceId=same question=q',
      '2026-12-04 10:00:01.000 [t2] INFO  c.X:2 - [agent][结束] traceId=same 迭代=1 有最终回答',
    ].join('\n')
    const parsed = parseAgentLog(crossThread)
    expect(parsed.traces).toHaveLength(1)
    expect(parsed.traces[0]!.hasAnswer).toBe(true)
  })
})

describe('summarizeTraces', () => {
  const { traces } = parseAgentLog(SAMPLE)

  it('统计总数与成功数', () => {
    const s = summarizeTraces(traces)
    expect(s.total).toBe(2)
    expect(s.answered).toBe(1)
    expect(s.hitIterationLimit).toBe(1)
  })

  // 两条链路都有起止行：aaa-111 是 100ms→2000ms（1900），
  // bbb-222 是 3000ms→4500ms（1500）。平均值 1700 是正确结果。
  it('多链路时取平均耗时与 p95', () => {
    const s = summarizeTraces(traces)
    expect(s.avgDurationMs).toBe(1700)
    // 两个样本时 p95 取较大那个
    expect(s.p95DurationMs).toBe(1900)
  })

  // 样本里的工具异常没有 traceId，归不到链路，所以链路内的计数是 0。
  // 这是如实反映日志的局限，不是统计错误。
  it('无 traceId 的工具异常不计入链路统计', () => {
    expect(summarizeTraces(traces).toolErrorTotal).toBe(0)
  })

  it('空输入不产生 NaN', () => {
    const s = summarizeTraces([])
    expect(s.avgDurationMs).toBeNull()
    expect(s.p95DurationMs).toBeNull()
    expect(s.avgIterations).toBeNull()
    expect(Number.isNaN(s.toolErrorTotal)).toBe(false)
  })
})
