/**
 * `ops_read_log` 的路径白名单 guard。
 *
 * guard 的语义来自 DSH 的 `@deepseek-ai/dsh-tools`：它在 `tools/pre-execute`
 * 之后、工具函数体之前执行，返回值只能是"拒绝"或"弃权"，没有"允许"这个结果，
 * 因此后续 listener 无法把一次拒绝翻案。参见
 * `deepseek-harness/packages/core/tools/src/contracts.ts` 的 `ToolGuard`。
 *
 * 本层遵守安全模型里的 fail closed：任何取不到、看不懂的参数都按拒绝处理。
 */

import type { ToolExecution, ToolGuard, ToolGuardDenial, ToolsService } from '@deepseek-ai/dsh-tools'
import { assertPathUnderRoots, type RealPathResolver } from './paths.ts'

/** 被本 guard 监管的工具名。 */
export const GUARDED_TOOL = 'ops_read_log'

/** `applyOpsGuard` 需要的配置。 */
export interface OpsGuardConfig {
  /** 允许 `ops_read_log` 读取的根路径白名单。 */
  readonly logRoots: readonly string[]
  /**
   * 真实路径解析函数，默认用 `realpathSync`。
   * 测试注入假实现，避免依赖宿主文件系统里真的存在符号链接。
   */
  readonly resolveRealPath?: RealPathResolver
  /** 拒绝时写进宿主日志的 logger；省略则不记。 */
  readonly logger?: GuardLogger
  /**
   * `ops_record_lesson` 允许写入的模块名。
   *
   * 省略时用 {@link DEFAULT_LESSON_SCOPES}。配成空数组等于禁止写经验——
   * 这是一个有意义的配置（只读部署），所以空数组不当作"未配置"处理。
   */
  readonly allowedScopes?: readonly string[]
}

/** 默认允许写经验的模块名，与 `config/modules.yml` 对齐。 */
export const DEFAULT_LESSON_SCOPES: readonly string[] = Object.freeze([
  'global',
  'nginx',
  'redis',
  'agent',
  'system',
])

/**
 * guard 与审计层用到的最小 logger 接口。
 *
 * 不直接用 Cordis 的 `Context['logger']`：这两层只写 warn 与 info，收窄之后
 * 测试里的假 logger 不必实现整个 logger 接口。
 */
interface GuardLogger {
  /**
   * 记录一条告警。
   * @param message - 告警文本。
   * @returns 无返回值。
   */
  warn(message: string): void
}

/**
 * `applyOpsGuard` 需要的最小上下文：只要求工具服务的 `guard` 方法。
 *
 * 不直接写 `Context`：插件可能通过 `ctx.get('tools')` 拿到服务，也可能用
 * 注入后的 `ctx.tools`，两种形态都要能用同一个函数注册。
 */
export interface OpsGuardContext {
  /** DSH 的工具服务，只用它的 `guard` 注册方法。 */
  readonly tools: Pick<ToolsService, 'guard'>
}

/** 把 JSON 序列化压成一段总是能放进错误文本的描述，不抛错。 */
function safeJson(value: unknown): string {
  try {
    const text = JSON.stringify(value)
    return text === undefined ? '"[undefined]"' : text
  } catch {
    // 拒绝原因里回显原始参数，便于模型纠正；序列化不了就只说它不可序列化。
    return '"[unserializable]"'
  }
}

/**
 * 从 `exec.arguments`（类型上是 `unknown`）里安全取出字符串字段。
 *
 * 不用 `as` 断言，而是逐层用类型守卫收窄；`exec.arguments` 来自模型，
 * 它可能是 `null`、数组、或者 `path` 是数字的对象。
 * @param args - 工具调用的参数值，来自模型，完全不可信。
 * @param key - 要取的字段名。
 * @returns 字段是字符串时返回它；否则返回 null。
 */
function readStringArg(args: unknown, key: string): string | null {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return null
  // 收窄成"可按键取值的对象"：`Record<string, unknown>` 的索引签名不会掩盖
  // 缺失字段，缺失时读到 undefined。
  const record = args as Record<string, unknown>
  const value = record[key]
  return typeof value === 'string' ? value : null
}

/**
 * 构造一条拒绝。原因文本会原样成为模型看到的错误，所以只放路径与规则，
 * 不放日志内容，也不给出"换个路径试试"这类可被注入利用的暗示。
 * @param target - 模型给出的原始路径参数文本。
 * @param resolved - 解析符号链接后的路径。
 * @param roots - 当前白名单，写进提示便于部署方自查。
 * @returns guard 的拒绝值。
 */
function deny(target: string, resolved: string, roots: readonly string[]): ToolGuardDenial {
  return {
    reason:
      `Access denied: path "${target}" resolves to "${resolved}", which is outside the ` +
      `allowed log roots (${roots.length === 0 ? 'none configured' : roots.join(', ')}). ` +
      'Only files under the configured log roots can be read.',
    info: { name: 'PathNotAllowed', code: 'PATH_NOT_ALLOWED' },
  }
}

/**
 * 按配置校验一次 `ops_read_log` 调用的路径。
 *
 * 抽成独立函数，便于在没有 Cordis 上下文的情况下直接单测。
 * @param execution - 待校验的调用；只读用它的 `name` 与 `arguments`。
 * @param config - 白名单与可选的 realpath 注入。
 * @returns 拒绝时返回 `{ reason, info }`；放行时返回 undefined。
 */
export function checkOpsReadLog(
  execution: Readonly<ToolExecution>,
  config: OpsGuardConfig,
): ToolGuardDenial | undefined {
  const target = readStringArg(execution.arguments, 'path')
  // fail closed：参数不是对象、缺 `path`、`path` 不是字符串，一律拒绝。
  if (target === null || target.length === 0) {
    return {
      reason:
        `Access denied: ${GUARDED_TOOL} requires a non-empty string "path" argument; ` +
        `received ${safeJson(execution.arguments)}.`,
      info: { name: 'PathNotAllowed', code: 'PATH_NOT_ALLOWED' },
    }
  }
  // 白名单为空时 `assertPathUnderRoots` 会拒绝一切；这里显式短路，省一次 I/O。
  if (config.logRoots.length === 0) {
    return {
      reason: 'Access denied: no log roots are configured, so no path can be read.',
      info: { name: 'PathNotAllowed', code: 'PATH_NOT_ALLOWED' },
    }
  }
  const verdict = assertPathUnderRoots(target, config.logRoots, config.resolveRealPath)
  if (verdict.ok) return undefined
  return deny(target, verdict.resolved, config.logRoots)
}

/** 写经验的工具名。它写 `module.md` 与 `lessons/`，路径由 scope 推导，不由模型给。 */
export const LESSON_TOOL = 'ops_record_lesson'

/**
 * 校验 `ops_record_lesson` 的 scope。
 *
 * 路径不是你直接传的——由 `scope` 拼出 `{workspaceRoot}/modules/<scope>/...`。
 * 所以危险点是 **scope 里的路径穿越**（`../../etc`），必须在 guard 里挡掉，
 * 而不是指望工具内部再检查一遍。
 * @param execution - 待校验的调用。
 * @param allowedScopes - 允许的模块名。
 * @returns 拒绝时返回 `{ reason, info }`；放行时返回 undefined。
 */
export function checkOpsRecordLesson(
  execution: Readonly<ToolExecution>,
  allowedScopes: readonly string[],
): ToolGuardDenial | undefined {
  const scope = readStringArg(execution.arguments, 'scope')
  if (scope === null || scope.length === 0) {
    return {
      reason: `Access denied: ${LESSON_TOOL} requires a non-empty string "scope" argument.`,
      info: { name: 'ScopeNotAllowed', code: 'SCOPE_NOT_ALLOWED' },
    }
  }
  // 只接受纯字母数字与连字符，杜绝 `../`、`/`、`\` 这类穿越。
  if (!/^[a-z0-9-]+$/.test(scope)) {
    return {
      reason:
        `Access denied: scope "${scope}" contains characters other than [a-z0-9-]. ` +
        'Module names may not contain path separators.',
      info: { name: 'ScopeNotAllowed', code: 'SCOPE_NOT_ALLOWED' },
    }
  }
  if (!allowedScopes.includes(scope)) {
    return {
      reason: `Access denied: scope "${scope}" is not in the allowed list (${allowedScopes.join(', ')}).`,
      info: { name: 'ScopeNotAllowed', code: 'SCOPE_NOT_ALLOWED' },
    }
  }
  return undefined
}

/**
 * 注册本插件的 guard：`ops_read_log` 的路径白名单，与 `ops_record_lesson` 的 scope 白名单。
 *
 * 只拦这两个工具；其它工具直接弃权（返回 undefined），因为 guard 是全局的，
 * 不能因为本插件不认识某个工具名就把它拒掉。
 * @param ctx - 提供 `tools.guard` 的上下文。
 * @param config - 白名单、可选的 realpath 注入与拒绝日志。
 * @returns 注册的 guard 的 disposer，由调用方通过 `ctx.effect` 管理生命周期。
 */
export function applyOpsGuard(ctx: OpsGuardContext, config: OpsGuardConfig): () => void {
  const guard: ToolGuard = execution => {
    if (execution.name === GUARDED_TOOL) {
      const denial = checkOpsReadLog(execution, config)
      // 拒绝也记一条 warn：guard 的返回只进模型与结果，宿主侧日志里留个痕迹，
      // 便于事后确认"是不是有人在试路径穿越"。
      if (denial !== undefined) {
        config.logger?.warn(`${GUARDED_TOOL} denied by path guard: ${denial.reason}`)
      }
      return denial
    }
    if (execution.name === LESSON_TOOL) {
      const denial = checkOpsRecordLesson(execution, config.allowedScopes ?? DEFAULT_LESSON_SCOPES)
      if (denial !== undefined) {
        config.logger?.warn(`${LESSON_TOOL} denied by scope guard: ${denial.reason}`)
      }
      return denial
    }
    return undefined
  }
  return ctx.tools.guard(guard)
}
