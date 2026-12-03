/**
 * 凭据读取：只从环境变量取，返回值永远不包含密码之外的任何诊断信息。
 *
 * 边界来自 `docs/scope-and-boundaries.md#security`：**凭据只通过环境变量传给子进程**，
 * 不进入 Config（Config 会进 YAML 和日志），也不进入命令行参数（`ps` 可见）。
 * 这里的函数是采集层唯一允许接触密码原文的地方；调用方拿到后只能塞进子进程环境。
 */

/** 环境变量的最小值：空白串视为未设置，避免 `REDIS_PASSWORD=` 被当成有效密码。 */
function isUsable(secret: string): boolean {
  return secret.trim().length > 0
}

/**
 * 从指定环境变量读取 Redis 密码。
 *
 * 失败一律返回 null 而不是抛错，且返回的信息里**不含密码**——连变量名之外的上下文都不带，
 * 这样无论调用方把返回值写进报告、日志还是告警，都不会泄漏凭据。
 * @param envVar - 环境变量名，例如 `OPS_REDIS_PASSWORD`。
 * @returns 密码原文；变量名为空、变量未设置或值为空白时返回 null。
 */
export function redisPasswordFromEnv(envVar: string): string | null {
  const name = envVar.trim()
  if (name.length === 0) return null
  const value = process.env[name]
  if (value === undefined || !isUsable(value)) return null
  return value
}

/**
 * 判断密码是否已配置，只返回布尔值。
 *
 * 用于在报告里写"密码已通过环境变量提供 / 未提供"，而不必把密码本身递给渲染层。
 * @param envVar - 环境变量名。
 * @returns 存在可用密码时为 true。
 */
export function hasRedisPasswordFromEnv(envVar: string): boolean {
  return redisPasswordFromEnv(envVar) !== null
}
