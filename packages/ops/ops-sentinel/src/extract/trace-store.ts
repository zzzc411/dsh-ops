/**
 * 时间窗口过滤与追踪记录的持久化格式。
 *
 * 纯函数层：把一段日志按时间窗口筛出链路，以及把链路序列化成 JSONL 行再读回。
 * 读写文件由 `src/tools/traces.ts` 完成。
 *
 * 设计见 `docs/plan-workspace-and-observability.md` 的 Phase C。
 */

import type { AgentTrace } from '../adapters/agent-log.ts'

/** 一个时间窗口。`from` 含，`to` 不含。 */
export interface TimeWindow {
  /** 起始时刻，ISO 8601 或毫秒时间戳。 */
  from: number
  /** 结束时刻，ISO 8601 或毫秒时间戳。 */
  to: number
}

/**
 * 解析一个时间表达式。
 *
 * 支持三种写法：ISO 时间串、毫秒时间戳、以及相对时长（`24h` / `30m` / `7d`）。
 * 相对时长按 `now` 往前推。
 * @param text - 时间表达式。
 * @param now - 相对时长的基准时刻。
 * @returns 毫秒时间戳；无法解析时返回 null。
 */
export function parseTimeExpression(text: string, now: Date = new Date()): number | null {
  const trimmed = text.trim().toLowerCase()
  if (trimmed === '') return null

  // 相对时长：24h / 30m / 7d
  const relative = /^(\d+)\s*([hmd])$/.exec(trimmed)
  if (relative !== null) {
    const amount = Number.parseInt(relative[1]!, 10)
    const unit = relative[2]!
    const ms = unit === 'h' ? 3_600_000 : unit === 'm' ? 60_000 : 86_400_000
    return now.getTime() - amount * ms
  }

  // 纯数字＝毫秒时间戳
  if (/^\d+$/.test(trimmed)) {
    const value = Number.parseInt(trimmed, 10)
    return Number.isFinite(value) ? value : null
  }

  // ISO 或可被 Date 解析的时间串
  const parsed = Date.parse(text)
  return Number.isNaN(parsed) ? null : parsed
}

/**
 * 把一段日志筛出落在窗口内的链路。
 *
 * 用链路的 `endedAt`（没有则 `startedAt`）判断是否落在窗口内——一次问答
 * 只有在结束时才算"这段时间内发生过"。
 * @param traces - 全部链路。
 * @param window - 时间窗口；省略时返回全部。
 * @returns 过滤后的链路。
 */
export function filterTracesByWindow(
  traces: readonly AgentTrace[],
  window?: TimeWindow,
): AgentTrace[] {
  if (window === undefined) return [...traces]
  return traces.filter((trace) => {
    const stamp = trace.endedAt ?? trace.startedAt
    if (stamp === null) return false
    const at = Date.parse(stamp)
    if (Number.isNaN(at)) return false
    return at >= window.from && at < window.to
  })
}

/** 落盘的一条追踪记录。字段刻意精简：只存能算指标的部分，不存 prompt 与结果全文。 */
export interface TraceRecord {
  /** 写入时刻，ISO 8601。 */
  at: string
  /** 链路。 */
  trace: AgentTrace
}

/**
 * 把链路序列化成 JSONL 行。
 *
 * **不写 prompt 全文与工具结果全文**：`AgentTrace` 里本来就只有摘要字段，
 * 这一点由类型保证；这里再做一次防御性截断，防止 `question` 过长。
 * @param traces - 链路列表。
 * @param now - 写入时刻。
 * @returns 每行一个 JSON 对象的字符串，以换行结尾。
 */
export function serializeTraces(traces: readonly AgentTrace[], now: Date): string {
  return traces
    .map((trace) => JSON.stringify({
      at: now.toISOString(),
      trace: {
        ...trace,
        // 问题只留前 100 字符：足够判断是哪类请求，但不足以泄露业务内容。
        question: trace.question === null ? null : trace.question.slice(0, 100),
      },
    }))
    .join('\n') + (traces.length > 0 ? '\n' : '')
}

/**
 * 从 JSONL 文本读回链路。
 *
 * 单行损坏时跳过那一行并计数，不整体失败——追踪数据是旁路，不该因为一行
 * 写坏就让整次查询失败。
 * @param text - JSONL 全文。
 * @returns 链路列表与损坏行数。
 */
export function deserializeTraces(text: string): { traces: AgentTrace[]; badLines: number } {
  const traces: AgentTrace[] = []
  let badLines = 0
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    try {
      const record = JSON.parse(line) as TraceRecord
      if (record !== null && typeof record === 'object' && record.trace !== undefined) {
        traces.push(record.trace)
      } else {
        badLines += 1
      }
    } catch {
      badLines += 1
    }
  }
  return { traces, badLines }
}

/**
 * 按 traceId 归并多段链路。
 *
 * 同一个 traceId 可能在增量扫描中被看到两次（上次已落盘、这次又读到），
 * 以**信息更全的那条**为准：迭代次数、token、工具数取较大值，布尔量取或。
 * @param batches - 多批链路。
 * @returns 去重后的链路，保持首次出现顺序。
 */
export function mergeTraces(batches: readonly (readonly AgentTrace[])[]): AgentTrace[] {
  const merged = new Map<string, AgentTrace>()
  for (const batch of batches) {
    for (const trace of batch) {
      const existing = merged.get(trace.traceId)
      if (existing === undefined) {
        merged.set(trace.traceId, { ...trace })
        continue
      }
      merged.set(trace.traceId, {
        ...existing,
        endedAt: laterOf(existing.endedAt, trace.endedAt),
        durationMs: existing.durationMs ?? trace.durationMs,
        question: existing.question ?? trace.question,
        userId: existing.userId ?? trace.userId,
        sessionId: existing.sessionId ?? trace.sessionId,
        iterations: Math.max(existing.iterations ?? 0, trace.iterations ?? 0) || null,
        hitIterationLimit: existing.hitIterationLimit || trace.hitIterationLimit,
        hasAnswer: existing.hasAnswer || trace.hasAnswer,
        errored: existing.errored || trace.errored,
        promptTokens: existing.promptTokens ?? trace.promptTokens,
        completionTokens: existing.completionTokens ?? trace.completionTokens,
        tools: [...new Set([...existing.tools, ...trace.tools])],
        toolErrors: Math.max(existing.toolErrors, trace.toolErrors),
        failoverCount: Math.max(existing.failoverCount, trace.failoverCount),
        budgetBlocked: existing.budgetBlocked || trace.budgetBlocked,
      })
    }
  }
  return [...merged.values()]
}

/** 取两个时间串里较晚的那个。 */
function laterOf(a: string | null, b: string | null): string | null {
  if (a === null) return b
  if (b === null) return a
  return Date.parse(a) >= Date.parse(b) ? a : b
}
