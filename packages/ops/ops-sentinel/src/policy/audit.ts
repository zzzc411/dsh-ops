/**
 * 工具执行的审计观察器：把每次 `tools/result` 追加成一行 JSON。
 *
 * 安全模型里的"审计不可篡改"由本文件负责：只追加，不修改、不删除。
 * 参见 `docs/scope-and-boundaries.md#security` 的原则 4。
 *
 * 写入失败绝不影响主流程。`tools/result` 是 `emit` 事件，DSH 自身会兜住
 * listener 抛出的错误，但那只是不崩，审计会静默缺行；这里显式 catch 并告警，
 * 让缺行变成可见的事实。
 */

import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { PreToolDecision, ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'

/** 写审计用的 logger 窄接口。 */
interface AuditLogger {
  /**
   * 记录一条告警。
   * @param message - 告警文本。
   * @returns 无返回值。
   */
  warn(message: string): void
}

/** `applyAuditObserver` 需要的配置。 */
export interface AuditConfig {
  /** 审计文件所在目录，按 `<auditDir>/YYYY-MM-DD.jsonl` 落盘。 */
  readonly auditDir: string
  /** 写失败时用的 logger；省略则吞掉错误。 */
  readonly logger?: AuditLogger
  /** 取当前时刻；测试注入固定时钟。 */
  readonly now?: () => Date
}

/** 一条审计记录，逐行写成一个 JSON 对象。 */
export interface AuditEntry {
  /** 记录时刻，ISO 8601。 */
  ts: string
  /** 工具名。 */
  tool: string
  /** 调用参数；无法序列化时退化成描述文本，不抛错。 */
  args: string
  /** 本次调用是否失败。 */
  isError: boolean
  /**
   * 耗时毫秒。
   *
   * 由 `tools/pre-execute` 记下的开始时刻算出。没有预执行记录时（例如某条调用
   * 被 guard 在 pre-execute 之前拒绝）为 `null`——记不出真实耗时就不要写一个假的 0。
   */
  durationMs: number | null
}

/**
 * `applyAuditObserver` 需要的最小上下文：一个 `on` 注册点。
 *
 * `'tools/result'` 是 emit 事件，回调签名是 `(exec, result) => undefined`。
 */
export interface AuditContext {
  /**
   * 注册 `tools/result` 观察器（emit 事件）。
   * @param event - 固定为 `'tools/result'`。
   * @param listener - 收到冻结后的执行身份与结果。
   * @returns 注销监听的方法。
   */
  on(
    event: 'tools/result',
    listener: (exec: Readonly<ToolExecution>, result: Readonly<ToolExecutionResult>) => undefined,
  ): () => void
  /**
   * 注册 `tools/pre-execute` 中间件（waterfall），只为给耗时打点。
   * @param event - 固定为 `'tools/pre-execute'`。
   * @param listener - 记录开始时刻后必须调用 `next()` 放行。
   * @returns 注销监听的方法。
   */
  on(
    event: 'tools/pre-execute',
    listener: (exec: ToolExecution, next: () => Promise<PreToolDecision>) => Promise<PreToolDecision>,
  ): () => void
}

/** JSON 序列化，失败时退回一段可读文本而不是抛错。 */
function safeJson(value: unknown): string {
  try {
    const text = JSON.stringify(value)
    return text === undefined ? '"[undefined]"' : text
  } catch {
    // 循环引用或 BigInt 会让 JSON.stringify 抛错；审计要的是"这次调用发生过"，
    // 记不下来参数就记下失败原因。
    return '"[unserializable]"'
  }
}

/**
 * 把时刻格式化成审计文件名用的 `YYYY-MM-DD`（UTC）。
 * @param moment - 记录时刻。
 * @returns `YYYY-MM-DD` 形式的日期串。
 */
export function auditDateKey(moment: Date): string {
  return moment.toISOString().slice(0, 10)
}

/**
 * 把一次调用压成审计记录。
 * @param execution - 刚跑完的调用。
 * @param result - 它的最终结果，只读 `isError`。
 * @param moment - 记录时刻。
 * @param startedAt - 该调用在 `tools/pre-execute` 记下的开始时刻；未知时为 null。
 * @returns 可直接序列化成一行 JSON 的记录。
 */
export function toAuditEntry(
  execution: Readonly<ToolExecution>,
  result: Readonly<ToolExecutionResult>,
  moment: Date,
  startedAt: number | null = null,
): AuditEntry {
  return {
    ts: moment.toISOString(),
    tool: execution.name,
    args: safeJson(execution.arguments),
    isError: result.isError,
    durationMs: startedAt === null ? null : Math.max(0, moment.getTime() - startedAt),
  }
}

/**
 * 追加一行到当天的审计文件。
 *
 * 先 `mkdir -p` 再 append：两个操作都是幂等的，file 已存在时 `appendFile` 直接追加。
 * @param auditDir - 审计目录。
 * @param entry - 待写入的记录。
 * @returns 写入完成的 promise；调用方负责 catch。
 */
async function appendEntry(auditDir: string, entry: AuditEntry): Promise<void> {
  await mkdir(auditDir, { recursive: true })
  await appendFile(join(auditDir, `${auditDateKey(new Date(entry.ts))}.jsonl`), `${JSON.stringify(entry)}\n`, 'utf8')
}

/**
 * 注册审计观察器。
 *
 * 每次 `tools/result` 追加一行 JSON；写盘是异步的，观察器本身同步返回，不阻塞
 * 主流程。写失败只告警，不抛、不重试、不改变工具结果。
 * @param ctx - 提供 `on` 的上下文。
 * @param config - 审计目录、logger 与可选的时钟注入。
 * @returns 注册的监听器的 disposer。
 */
export function applyAuditObserver(ctx: AuditContext, config: AuditConfig): () => void {
  const now = config.now ?? (() => new Date())
  // 按 callId 记开始时刻。`tools/result` 的载荷里没有耗时，只能自己在
  // pre-execute 打点。用 Map 而非 WeakMap，因为两个事件的 exec 可能不是同一对象引用。
  const startedAt = new Map<string, number>()
  /** 只保留最近的一批，避免长时间运行的进程无限增长。 */
  const MAX_TRACKED = 512

  const preListener = async (
    execution: ToolExecution,
    next: () => Promise<PreToolDecision>,
  ): Promise<PreToolDecision> => {
    if (startedAt.size >= MAX_TRACKED) {
      // 丢弃最旧的一条；Map 保持插入顺序。
      const oldest = startedAt.keys().next()
      if (!oldest.done) startedAt.delete(oldest.value)
    }
    startedAt.set(execution.callId, now().getTime())
    return next()
  }
  const disposePre = ctx.on('tools/pre-execute', preListener)

  const listener = (
    execution: Readonly<ToolExecution>,
    result: Readonly<ToolExecutionResult>,
  ): undefined => {
    const start = startedAt.get(execution.callId) ?? null
    startedAt.delete(execution.callId)
    let entry: AuditEntry
    try {
      entry = toAuditEntry(execution, result, now(), start)
    } catch (error: unknown) {
      // `toAuditEntry` 已经吞掉了序列化错误，走到这里说明是更意外的问题
      // （例如注入的时钟抛错）。审计放弃这一条，主流程继续。
      config.logger?.warn(`audit: failed to build entry for "${execution.name}": ${describe(error)}`)
      return undefined
    }
    void appendEntry(config.auditDir, entry).catch((error: unknown) => {
      config.logger?.warn(`audit: failed to append "${execution.name}" entry: ${describe(error)}`)
    })
    return undefined
  }
  const disposeResult = ctx.on('tools/result', listener)
  return () => {
    disposePre()
    disposeResult()
    startedAt.clear()
  }
}

/** 把错误压成一行文本，避免审计告警本身变成长篇堆栈。 */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
