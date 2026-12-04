/**
 * 解析用户 AI 服务的日志，按 traceId 聚合成一次问答的链路。
 *
 * 目标日志来自 `buildcloud-module-ai`（不是 DSH 自身），由它的 `logback-spring.xml`
 * 输出，格式：
 *
 * ```
 * 2026-12-03 00:55:31.748 [Thread-7] INFO  c.a.nacos...:111 - [agent][开始] traceId=... question=...
 * ```
 *
 * 其中 `[模块][动作]` 之后是 `key=value` 序列。本文件只做**纯函数解析**，
 * 不读文件、不调模型，因此可以用真实日志行直接单测。
 *
 * 设计见 `docs/plan-workspace-and-observability.md` 的 Phase C。
 */

/** 一行日志的结构化结果。 */
export interface ParsedLine {
  /** 日志时间，ISO 8601；解析失败时为 null。 */
  timestamp: string | null
  /** 线程名。 */
  thread: string | null
  /** 级别：INFO / WARN / ERROR / DEBUG。 */
  level: string | null
  /** 产生日志的类（logger 名的尾部段）。 */
  logger: string | null
  /** 消息体，已去掉前缀。 */
  message: string
  /** 消息体里的 `[模块][动作]` 标记，如 `[agent][开始]`。 */
  marker: string | null
  /** 解析出的 `key=value` 字段。 */
  fields: Record<string, string>
}

/** 一次完整问答的链路。 */
export interface AgentTrace {
  /** 贯穿全链路的 traceId。 */
  traceId: string
  /** 首次出现的时间。 */
  startedAt: string | null
  /** 最后一次出现的时间。 */
  endedAt: string | null
  /** 起止时间差，毫秒；无法计算时为 null。 */
  durationMs: number | null
  /** 问题摘要（来自 `[agent][开始]`）。 */
  question: string | null
  /** 用户与租户。 */
  userId: string | null
  /** 会话编号。 */
  sessionId: string | null
  /** 迭代次数（取最后一次 `[agent][迭代 n]` 的 n 或 `[agent][结束]` 的迭代字段）。 */
  iterations: number | null
  /** 是否顶到迭代上限。 */
  hitIterationLimit: boolean
  /** 是否有最终回答。 */
  hasAnswer: boolean
  /** 是否走了异常兜底。 */
  errored: boolean
  /** prompt token 合计。 */
  promptTokens: number | null
  /** completion token 合计。 */
  completionTokens: number | null
  /** 调用的工具名（去重，保持首次顺序）。 */
  tools: string[]
  /** 工具执行异常次数。 */
  toolErrors: number
  /** 备用供应商被启用的次数。 */
  failoverCount: number
  /** 是否触发预算熔断。 */
  budgetBlocked: boolean
}

/** 一个会话的解析结果。 */
export interface ParseResult {
  /** 全部日志行。 */
  lines: ParsedLine[]
  /** 按 traceId 聚合的链路，按首次出现顺序。 */
  traces: AgentTrace[]
  /** 无法归属到 traceId 的错误行（如启动失败）。 */
  orphanErrors: ParsedLine[]
  /**
   * 带业务信号但**没有 traceId** 的行。
   *
   * 实测业务代码里 `[agent][工具执行异常]`、`[failover]` 这类 WARN 不打 traceId，
   * 所以无法归到某一次问答。如实收集起来而不是丢掉：它们说明"有事发生但链不上"，
   * 本身就是值得报的观察。
   */
  untracedSignals: ParsedLine[]
}

/**
 * 日志行前缀：`时间 [线程] 级别 logger:行号 - `。
 *
 * logger 可能很长且含点，`%logger{50}` 会截断成 `c.a.nacos...` 这种形式，
 * 所以用非贪婪匹配到 `:数字 - ` 为止。
 */
const LINE_RE =
  /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}) \[([^\]]+)\] ([A-Z]+)\s+([^\s:]+):\d+ - (.*)$/

/** `[模块][动作]` 形式的标记。 */
const MARKER_RE = /^\[([^\]\s]+)\]\[([^\]]+)\]/

/**
 * `key=value` 对，value 到下一个空格或行尾为止。
 *
 * key 允许 Unicode 字母：业务代码里有 `迭代=2`、`耗时=1900ms` 这种中文 key，
 * 只匹配 ASCII 会把它们整条漏掉。
 */
const FIELD_RE = /([\p{L}_][\p{L}\p{N}_]*)=([^\s]+)/gu

/**
 * 把 Java 日志的时间戳转成 ISO 8601。
 *
 * 日志不带时区，按部署时区解释；这里按本地时区处理并保留毫秒。
 * @param text - `YYYY-MM-DD HH:mm:ss.SSS`。
 * @returns ISO 字符串；格式不符时返回 null。
 */
export function toIsoTime(text: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\.(\d{3})$/.exec(text)
  if (m === null) return null
  const [, y, mo, d, h, mi, s, ms] = m
  const date = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), Number(ms))
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

/**
 * 解析单行日志。
 * @param raw - 原始行，可能带 ANSI 颜色码。
 * @returns 结构化结果；不是可识别格式时 `marker` 为 null，但仍返回消息体。
 */
export function parseLine(raw: string): ParsedLine {
  // 去掉控制台高亮的 ANSI 转义：`\x1b[1;31mERROR\x1b[0;39m`
  const line = raw.replace(/\u001b\[[0-9;]*m/g, '')
  const m = LINE_RE.exec(line)
  if (m === null) {
    return {
      timestamp: null,
      thread: null,
      level: null,
      logger: null,
      message: line.trim(),
      marker: null,
      fields: {},
    }
  }
  const [, time, thread, level, logger, captured] = m
  const message = captured ?? ''
  const markerMatch = MARKER_RE.exec(message.trim())
  const marker = markerMatch === null ? null : `[${markerMatch[1]}][${markerMatch[2]}]`

  const fields: Record<string, string> = {}
  for (const fm of message.matchAll(FIELD_RE)) {
    const key = fm[1]
    const value = fm[2]
    if (key !== undefined && value !== undefined) fields[key] = value
  }

  return {
    timestamp: toIsoTime(time!),
    thread: thread ?? null,
    level: level ?? null,
    logger: logger ?? null,
    message: message ?? '',
    marker,
    fields,
  }
}

/** 在一组链路里找到或新建 traceId 对应的记录。 */
function ensureTrace(
  map: Map<string, AgentTrace>,
  traceId: string,
  timestamp: string | null,
): AgentTrace {
  const existing = map.get(traceId)
  if (existing !== undefined) {
    if (timestamp !== null) existing.endedAt = timestamp
    return existing
  }
  const created: AgentTrace = {
    traceId,
    startedAt: timestamp,
    endedAt: timestamp,
    durationMs: null,
    question: null,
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
  map.set(traceId, created)
  return created
}

/** 取整数字段。 */
function intField(fields: Record<string, string>, key: string): number | null {
  const value = fields[key]
  if (value === undefined) return null
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) ? parsed : null
}

/** 在一条消息里是否出现需要关注的业务信号（不论有没有 traceId）。 */
const SIGNAL_PATTERNS: readonly RegExp[] = [
  /\[agent\]\[工具执行异常\]/,
  /\[failover\]/,
  /\[checkBudget\]/,
  /\[agent\]\[异常兜底\]/,
  /\[agent\]\[达到迭代上限\]/,
]

/**
 * 解析整段日志并按 traceId 聚合。
 *
 * 只认 `buildcloud-module-ai` 打出的那几个标记；其它行照样返回在 `lines` 里，
 * 供上层做关键词检索，但不会进入链路。
 * @param text - 日志全文，可含多行与堆栈。
 * @returns 全部行、聚合链路、无法归属的错误行、以及无 traceId 的业务信号。
 */
export function parseAgentLog(text: string): ParseResult {
  const lines: ParsedLine[] = []
  const traces = new Map<string, AgentTrace>()

  for (const raw of text.split('\n')) {
    if (raw.trim() === '') continue
    const line = parseLine(raw)
    lines.push(line)

    const traceId = line.fields['traceId']
    const marker = line.marker

    // 堆栈行不进任何集合
    if (line.timestamp === null && /^\s+at\s/.test(line.message)) continue

    if (traceId === undefined) {
      // 有业务信号但没有 traceId：收集起来，说明"有事发生但链不上"。
      if (SIGNAL_PATTERNS.some((re) => re.test(line.message))) {
        lines[lines.length - 1]!.fields['__untraced'] = 'true'
      } else if (line.level === 'ERROR') {
        lines[lines.length - 1]!.fields['__orphan'] = 'true'
      }
      continue
    }

    if (marker === null) {
      // 有 traceId 但没有 [模块][动作] 标记，可能是跨模块的运维信号。
      if (/\[failover\]/.test(line.message)) {
        ensureTrace(traces, traceId, line.timestamp).failoverCount += 1
      }
      continue
    }

    const trace = ensureTrace(traces, traceId, line.timestamp)

    switch (marker) {
      case '[agent][开始]':
        trace.question = line.fields['question'] ?? null
        trace.userId = line.fields['userId'] ?? null
        trace.sessionId = line.fields['sessionId'] ?? null
        break
      case '[agent][迭代]': {
        // 日志格式是 `[agent][迭代 3]`，数字在标记里而不是 key=value。
        const fromMarker = /\[agent\]\[迭代 (\d+)\]/.exec(line.message)
        if (fromMarker !== null) trace.iterations = Number.parseInt(fromMarker[1]!, 10)
        break
      }
      case '[agent][结束]':
        trace.hasAnswer = true
        trace.iterations = intField(line.fields, '迭代') ?? trace.iterations
        break
      case '[agent][达到迭代上限]':
        trace.hitIterationLimit = true
        trace.iterations = intField(line.fields, 'iterations') ?? trace.iterations
        break
      case '[agent][异常兜底]':
        trace.errored = true
        break
      case '[agent][工具执行异常]': {
        trace.toolErrors += 1
        const tool = line.fields['tool']
        if (tool !== undefined && !trace.tools.includes(tool)) trace.tools.push(tool)
        break
      }
      case '[agentAsk][完成]':
        trace.iterations = intField(line.fields, '迭代') ?? trace.iterations
        trace.promptTokens = intField(line.fields, 'tokens') ?? trace.promptTokens
        break
      default:
        break
    }

    // 工具名出现在这几个标记里
    if (marker === '[ToolRegistry]' || marker === '[KnowledgeSearchTool]') {
      const tool = line.fields['tool'] ?? line.fields['name']
      if (tool !== undefined && !trace.tools.includes(tool)) trace.tools.push(tool)
    }

    // 跨模块的运维信号：不看标记，看内容
    if (/\[failover\]/.test(line.message)) trace.failoverCount += 1
    if (/\[checkBudget\]\[预算熔断\]/.test(line.message)) trace.budgetBlocked = true
  }

  // 算时长
  for (const trace of traces.values()) {
    if (trace.startedAt !== null && trace.endedAt !== null && trace.startedAt !== trace.endedAt) {
      const start = Date.parse(trace.startedAt)
      const end = Date.parse(trace.endedAt)
      if (Number.isFinite(start) && Number.isFinite(end)) trace.durationMs = end - start
    }
  }

  const orphanErrors = lines.filter((line) => line.fields['__orphan'] === 'true')
  const untracedSignals = lines.filter((line) => line.fields['__untraced'] === 'true')

  return { lines, traces: [...traces.values()], orphanErrors, untracedSignals }
}

/**
 * 汇总一批链路的指标。
 * @param traces - 聚合后的链路。
 * @returns 次数、成功率、耗时分位、迭代上限命中率。
 */
export function summarizeTraces(traces: readonly AgentTrace[]): {
  total: number
  answered: number
  errored: number
  hitIterationLimit: number
  avgDurationMs: number | null
  p95DurationMs: number | null
  avgIterations: number | null
  toolErrorTotal: number
} {
  const durations = traces
    .map((t) => t.durationMs)
    .filter((d): d is number => d !== null)
    .sort((a, b) => a - b)
  const iterations = traces
    .map((t) => t.iterations)
    .filter((n): n is number => n !== null)

  const avg = (values: readonly number[]): number | null =>
    values.length === 0 ? null : Math.round(values.reduce((s, v) => s + v, 0) / values.length)

  return {
    total: traces.length,
    answered: traces.filter((t) => t.hasAnswer).length,
    errored: traces.filter((t) => t.errored).length,
    hitIterationLimit: traces.filter((t) => t.hitIterationLimit).length,
    avgDurationMs: avg(durations),
    p95DurationMs: durations.length === 0
      ? null
      : durations[Math.min(durations.length - 1, Math.floor(durations.length * 0.95))]!,
    avgIterations: avg(iterations),
    toolErrorTotal: traces.reduce((s, t) => s + t.toolErrors, 0),
  }
}
