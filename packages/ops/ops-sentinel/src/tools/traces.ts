/**
 * `ops_agent_traces`：采集并查询用户 AI 服务的链路指标。
 *
 * 两个动作：
 *   - `collect`：读日志文件里某个时间窗口的行，解析成链路，追加到 `{tracesDir}/YYYY-MM-DD.jsonl`；
 *   - `query`：从已落盘的追踪数据里按窗口聚合指标。
 *
 * 为什么分两步：日志文件可能几十 MB，每次查询都重新解析不现实；而落盘后的
 * JSONL 是小得多的结构化数据，查询很快。采集幂等（同一 traceId 合并，不重复计数）。
 *
 * 设计见 `docs/plan-workspace-and-observability.md` 的 Phase C。
 */

import { appendFile, mkdir, readFile, readdir } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { ToolArgsError, defineTool } from '@deepseek-ai/dsh-tools'
import type { ResolvedConfig } from '../config.ts'
import { parseAgentLog, summarizeTraces, type AgentTrace } from '../adapters/agent-log.ts'
import {
  deserializeTraces,
  filterTracesByWindow,
  mergeTraces,
  parseTimeExpression,
  serializeTraces,
  type TimeWindow,
} from '../extract/trace-store.ts'

/** 单次采集读入的最大字节，防止把整个大日志读进内存。 */
const MAX_READ_BYTES = 8 * 1024 * 1024

/**
 * 读日志文件的尾部若干字节。
 *
 * 采集只关心近期的时间窗口，读全量没有意义。从尾部读 `maxBytes`，
 * 这样几 GB 的日志也只花固定内存。
 * @param path - 日志文件路径。
 * @param maxBytes - 最大读入字节。
 * @returns 文本与被截断的标记。
 */
export async function readTail(path: string, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  const { open } = await import('node:fs/promises')
  const handle = await open(path, 'r')
  try {
    const stat = await handle.stat()
    const size = stat.size
    if (size <= maxBytes) {
      const buffer = Buffer.alloc(size)
      await handle.read(buffer, 0, size, 0)
      return { text: buffer.toString('utf8'), truncated: false }
    }
    const buffer = Buffer.alloc(maxBytes)
    await handle.read(buffer, 0, maxBytes, size - maxBytes)
    let text = buffer.toString('utf8')
    // 尾部读可能从半行开始：丢掉第一个不完整的行。
    const newline = text.indexOf('\n')
    if (newline >= 0) text = text.slice(newline + 1)
    return { text, truncated: true }
  } finally {
    await handle.close()
  }
}

/**
 * 按日期找出窗口覆盖的追踪文件。
 * @param dir - 追踪目录。
 * @param window - 时间窗口。
 * @returns 文件路径列表。
 */
export async function traceFilesInWindow(dir: string, window: TimeWindow): Promise<string[]> {
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  const days = new Set<string>()
  for (let at = window.from; at < window.to; at += 86_400_000) {
    days.add(new Date(at).toISOString().slice(0, 10))
  }
  // 窗口跨时区边界时多取前后一天，宁可多读不遗漏。
  days.add(new Date(window.from - 86_400_000).toISOString().slice(0, 10))
  days.add(new Date(window.to).toISOString().slice(0, 10))
  return [...days]
    .sort()
    .map((day) => `${dir}/${day}.jsonl`)
    .filter((path) => names.includes(path.slice(dir.length + 1)))
}

/**
 * 从追踪文件里读出窗口内的全部链路。
 * @param dir - 追踪目录。
 * @param window - 时间窗口。
 * @returns 合并后、过滤后的链路，以及损坏行计数。
 */
export async function loadTraces(
  dir: string,
  window: TimeWindow,
): Promise<{ traces: AgentTrace[]; badLines: number; files: string[] }> {
  const files = await traceFilesInWindow(dir, window)
  const batches: AgentTrace[][] = []
  let badLines = 0
  for (const file of files) {
    try {
      const text = await readFile(file, 'utf8')
      const parsed = deserializeTraces(text)
      batches.push(parsed.traces)
      badLines += parsed.badLines
    } catch {
      // 文件在列目录后被删：跳过。
    }
  }
  const merged = mergeTraces(batches)
  return { traces: filterTracesByWindow(merged, window), badLines, files }
}

/**
 * 注册 `ops_agent_traces`。
 * @param ctx - 插件上下文。
 * @param config - 已解析配置。
 */
export function applyTracesTool(ctx: Context, config: ResolvedConfig): void {
  ctx.systemPrompt.section({
    name: 'tool:ops_agent_traces',
    order: ctx.systemPrompt.getSectionOrder('TOOL_READ') + 35,
    text: ({ scope }) => ctx.tools.get('ops_agent_traces', scope) === undefined
      ? ''
      : 'Use ops_agent_traces to look at the AI service (not this harness) calls: iterations, tool use, duration, tokens and failure signals per traceId. Collect first with an action of collect for a time window, then query it. Traces without a traceId cannot be attributed to one call and are reported separately.',
    retirement: 'ops_agent_traces is no longer available.',
  })

  ctx.tools.register(defineTool({
    name: 'ops_agent_traces',
    description: 'Collect or query the AI service call traces: per traceId iterations, tools, duration, tokens, and failure signals. Collect reads the service log; query aggregates what was collected.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        description: 'Either "collect" (parse the service log into the trace store) or "query" (aggregate stored traces).',
      },
      since: {
        type: 'string',
        required: true,
        description: 'Window start. Accepts a relative duration like 24h, 30m, 7d, or an ISO timestamp.',
      },
      until: { type: 'string', description: 'Window end. Defaults to now.' },
      logPath: {
        type: 'string',
        description: `collect only: absolute path of the AI service log. Defaults to the first configured agent logPath.`,
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', required: true },
          total: { type: 'integer', required: true },
          answered: { type: 'integer', required: true },
          errored: { type: 'integer', required: true },
          hitIterationLimit: { type: 'integer', required: true },
          avgDurationMs: { type: 'integer' },
          p95DurationMs: { type: 'integer' },
          avgIterations: { type: 'integer' },
          toolErrorTotal: { type: 'integer', required: true },
          untracedSignals: { type: 'integer', required: true },
          filesRead: { type: 'integer', required: true },
          badLines: { type: 'integer', required: true },
          rendered: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.rendered }],
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const action = args.action.trim()
      if (action !== 'collect' && action !== 'query') {
        throw new ToolArgsError([`action must be "collect" or "query", got ${JSON.stringify(args.action)}`])
      }

      const now = new Date()
      const from = parseTimeExpression(args.since, now)
      if (from === null) {
        throw new ToolArgsError([`since must be a relative duration (24h) or an ISO timestamp, got ${JSON.stringify(args.since)}`])
      }
      const to = args.until === undefined ? now.getTime() : parseTimeExpression(args.until, now)
      if (to === null) {
        throw new ToolArgsError([`until must be a relative duration or an ISO timestamp, got ${JSON.stringify(args.until)}`])
      }
      if (to <= from) throw new ToolArgsError(['until must be later than since'])
      const window: TimeWindow = { from, to }

      let untracedSignals = 0
      let filesRead = 0

      if (action === 'collect') {
        const logPath = args.logPath ?? config.agentLogPaths[0]
        if (logPath === undefined || logPath.trim() === '') {
          throw new ToolArgsError(['collect needs a logPath: pass it, or set agentLogPaths in the plugin config'])
        }
        let tail: { text: string; truncated: boolean }
        try {
          tail = await readTail(logPath, MAX_READ_BYTES)
        } catch (error: unknown) {
          throw new ToolArgsError([`cannot read ${logPath}: ${error instanceof Error ? error.message : String(error)}`])
        }

        const parsed = parseAgentLog(tail.text)
        const inWindow = filterTracesByWindow(parsed.traces, window)
        untracedSignals = parsed.untracedSignals.length
        filesRead = 1

        if (inWindow.length > 0) {
          await mkdir(config.tracesDir, { recursive: true })
          const day = now.toISOString().slice(0, 10)
          // appendFile 不支持 AbortSignal；写入前检查一次取消。
          exec.signal.throwIfAborted()
          await appendFile(`${config.tracesDir}/${day}.jsonl`, serializeTraces(inWindow, now), {
            encoding: 'utf8',
          })
        }

        const summary = summarizeTraces(inWindow)
        return {
          action,
          ...summaryValues(summary),
          untracedSignals,
          filesRead,
          badLines: 0,
          rendered: renderSummary(action, inWindow, summary, {
            untracedSignals,
            filesRead,
            badLines: 0,
            logPath,
            truncated: tail.truncated,
            window,
          }),
        }
      }

      // query：只读已落盘的数据。
      exec.signal.throwIfAborted()
      const loaded = await loadTraces(config.tracesDir, window)
      const summary = summarizeTraces(loaded.traces)
      return {
        action,
        ...summaryValues(summary),
        untracedSignals,
        filesRead: loaded.files.length,
        badLines: loaded.badLines,
        rendered: renderSummary(action, loaded.traces, summary, {
          untracedSignals,
          filesRead: loaded.files.length,
          badLines: loaded.badLines,
          window,
        }),
      }
    },
  }))
}

/** 把汇总结果展开成输出 schema 的字段，null 一律省略。 */
function summaryValues(summary: ReturnType<typeof summarizeTraces>): {
  total: number
  answered: number
  errored: number
  hitIterationLimit: number
  toolErrorTotal: number
  avgDurationMs?: number
  p95DurationMs?: number
  avgIterations?: number
} {
  return {
    total: summary.total,
    answered: summary.answered,
    errored: summary.errored,
    hitIterationLimit: summary.hitIterationLimit,
    toolErrorTotal: summary.toolErrorTotal,
    ...summary.avgDurationMs === null ? {} : { avgDurationMs: summary.avgDurationMs },
    ...summary.p95DurationMs === null ? {} : { p95DurationMs: summary.p95DurationMs },
    ...summary.avgIterations === null ? {} : { avgIterations: summary.avgIterations },
  }
}

/** 渲染成模型可读文本。 */
function renderSummary(
  action: string,
  traces: readonly AgentTrace[],
  summary: ReturnType<typeof summarizeTraces>,
  extra: {
    untracedSignals: number
    filesRead: number
    badLines: number
    logPath?: string
    truncated?: boolean
    window: TimeWindow
  },
): string {
  const range = `${new Date(extra.window.from).toISOString()} → ${new Date(extra.window.to).toISOString()}`
  const lines = [`AI 服务链路（${action}），窗口 ${range}`, '']
  if (extra.logPath !== undefined) {
    lines.push(`日志：${extra.logPath}${extra.truncated === true ? '（只读尾部）' : ''}`)
  }
  lines.push(`追踪文件：${extra.filesRead} 个${extra.badLines > 0 ? `，其中 ${extra.badLines} 行损坏已跳过` : ''}`)
  lines.push('')
  lines.push(`链路总数：${summary.total}`)
  lines.push(`  有最终回答：${summary.answered}`)
  lines.push(`  顶到迭代上限：${summary.hitIterationLimit}`)
  lines.push(`  异常兜底：${summary.errored}`)
  lines.push(`  工具执行异常：${summary.toolErrorTotal} 次`)
  if (summary.avgIterations !== null) lines.push(`  平均迭代：${summary.avgIterations} 轮`)
  if (summary.avgDurationMs !== null) lines.push(`  平均耗时：${summary.avgDurationMs}ms`)
  if (summary.p95DurationMs !== null) lines.push(`  P95 耗时：${summary.p95DurationMs}ms`)

  const failing = traces.filter((t) => t.hitIterationLimit || t.errored || !t.hasAnswer).slice(0, 5)
  if (failing.length > 0) {
    lines.push('', '最近的异常链路：')
    for (const trace of failing) {
      const why = trace.errored ? '异常兜底' : trace.hitIterationLimit ? '顶到迭代上限' : '无最终回答'
      lines.push(`  - ${trace.traceId}（${why}，${trace.iterations ?? '?'} 轮，${trace.durationMs ?? '?'}ms）`)
      if (trace.question !== null) lines.push(`    ${trace.question}`)
    }
  }

  if (extra.untracedSignals > 0) {
    lines.push(
      '',
      `另有 ${extra.untracedSignals} 行业务信号没有 traceId，无法归到具体链路：`,
      '  这本身是个观察——日志里那些 WARN 缺少 traceId，链路会断在它们身上。',
    )
  }

  if (summary.total === 0) {
    lines.push('', '窗口内没有可归属的链路。若日志里确有问答，可能是日志路径不对，或日志格式与解析器不符。')
  }

  return lines.join('\n')
}
