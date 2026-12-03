/**
 * 只读 shell 命令的执行封装。
 *
 * 所有 inspect 工具都走这里，而不是各自调 `ctx.shell`。集中一处的理由：
 * 超时必须一致，stdout 必须有界，失败必须变成可读的错误而不是裸异常。
 *
 * 设计要点：命令是本插件写死的字面量，不是模型输入拼出来的字符串。
 * 模型无法控制要执行什么命令，只能通过结构化参数影响"查哪个服务/哪个域名"，
 * 而那些参数在拼进命令前都会经过白名单校验。
 */

import type { Context } from '@deepseek-ai/cordis'
// 这个 import 不是占位：它把 `ctx.shell` 声明到 Cordis 的 Context 上。
import type {} from '@deepseek-ai/dsh-shell'

/** stdout 的捕获上限，与工具输出的字节预算保持一致。 */
const STDOUT_MAX_BYTES = 256 * 1024

/** 命令执行失败的统一错误。 */
export class OpsCommandError extends Error {
  /** 稳定的错误码，供工具层与测试断言。 */
  readonly code: string

  constructor(message: string, code: string) {
    super(message)
    this.name = 'OpsCommandError'
    this.code = code
  }
}

/** 一次命令执行的结果。 */
export interface CommandResult {
  /** 标准输出文本（被截断时是尾部）。 */
  stdout: string
  /** 标准错误文本（被截断时是尾部）。 */
  stderr: string
  /** 退出码；被信号杀死时为 null。 */
  exitCode: number | null
  /** stdout 是否因超出捕获预算而被截断。 */
  truncated: boolean
}

/**
 * 执行一条只读命令并收集输出。
 *
 * 非零退出码**不抛错**：`systemctl show` 对不存在的服务返回非零、
 * `grep` 没匹配到返回 1，这些都是巡检要观察的信息，不是基础设施故障。
 * 只有命令无法启动时才抛 {@link OpsCommandError}。
 * @param ctx - 插件上下文，提供 `ctx.shell`。
 * @param config - 已解析配置，提供超时。
 * @param command - 完整命令字符串；调用方负责保证它是可信的字面量。
 * @param signal - 调用方的取消信号。
 * @param env - 追加给子进程的环境变量。凭据只走这里，**不能**拼进 command：
 *   命令行会出现在进程列表里，环境变量不会。
 * @returns 命令的标准输出、标准错误、退出码与截断标记。
 * @throws OpsCommandError 当命令无法启动时。
 */
export async function runReadOnlyCommand(
  ctx: Context,
  config: { shellTimeoutMs: number },
  command: string,
  signal: AbortSignal,
  env?: Readonly<Record<string, string>>,
): Promise<CommandResult> {
  const spec = ctx.shell.resolve({
    command,
    timeoutMs: config.shellTimeoutMs,
    stdoutMaxBytes: STDOUT_MAX_BYTES,
    signal,
    ...env === undefined || Object.keys(env).length === 0 ? {} : { env: { ...env } },
  })
  let result: Awaited<ReturnType<Awaited<ReturnType<typeof ctx.shell.execute>>['result']>>
  try {
    const execution = await ctx.shell.execute(spec)
    result = await execution.result()
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new OpsCommandError(`command failed to run: ${detail}`, 'OPS_COMMAND_LAUNCH_FAILED')
  }
  return {
    stdout: result.stdout.text,
    stderr: result.stderr.text,
    exitCode: result.exitCode,
    truncated: result.stdout.truncated,
  }
}
