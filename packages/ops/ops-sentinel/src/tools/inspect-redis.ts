/**
 * `ops_inspect_redis`：读 Redis 运行状态。
 *
 * 采集与解析在 `../adapters/redis.ts`；本文件负责把适配器需要的执行器接到
 * DSH 的 shell 上，并把结果转成工具输出 schema。
 *
 * 密码只通过环境变量传给 `redis-cli`，绝不作为命令行参数——命令行会出现在
 * 进程列表里，任何能跑 `ps` 的用户都能看到。
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ResolvedConfig } from '../config.ts'
import { inspectRedis } from '../adapters/redis.ts'
import type { RedisCommandRunner } from '../adapters/redis.ts'
import { redisPasswordFromEnv } from '../adapters/credentials.ts'
import { runReadOnlyCommand } from './shell.ts'

/**
 * 注册 `ops_inspect_redis`。
 * @param ctx - 插件上下文。
 * @param config - 已解析配置。
 */
export function applyInspectRedisTool(ctx: Context, config: ResolvedConfig): void {
  ctx.systemPrompt.section({
    name: 'tool:ops_inspect_redis',
    order: ctx.systemPrompt.getSectionOrder('TOOL_READ') + 40,
    text: ({ scope }) => ctx.tools.get('ops_inspect_redis', scope) === undefined
      ? ''
      : 'Use ops_inspect_redis to read Redis memory, hit rate, keyspace, persistence status, and the slow log.',
    retirement: 'ops_inspect_redis is no longer available.',
  })

  ctx.tools.register(defineTool({
    name: 'ops_inspect_redis',
    description: 'Report Redis version, memory usage against maxmemory, fragmentation, hit rate, keyspace sizes, persistence status, and recent slow-log entries.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          version: { type: 'string' },
          uptimeSeconds: { type: 'integer' },
          connectedClients: { type: 'integer' },
          usedMemoryBytes: { type: 'integer' },
          maxMemoryBytes: { type: 'integer' },
          fragmentationRatio: { type: 'number' },
          hitRate: { type: 'number' },
          totalKeys: { type: 'integer', required: true },
          slowlogCount: { type: 'integer', required: true },
          persistence: { type: 'string', required: true },
          warnings: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args, value) => {
        const lines = ['Redis 巡检：']
        if (value.version !== undefined) lines.push(`  版本 ${value.version}`)
        if (value.usedMemoryBytes !== undefined) {
          const limit = value.maxMemoryBytes === undefined ? '无上限' : `${value.maxMemoryBytes} 字节`
          lines.push(`  内存 ${value.usedMemoryBytes} 字节 / ${limit}`)
        }
        if (value.hitRate !== undefined) lines.push(`  命中率 ${(value.hitRate * 100).toFixed(1)}%`)
        if (value.fragmentationRatio !== undefined) lines.push(`  碎片率 ${value.fragmentationRatio}`)
        if (value.connectedClients !== undefined) lines.push(`  连接数 ${value.connectedClients}`)
        lines.push(`  键总数 ${value.totalKeys}`)
        if (value.slowlogCount > 0) lines.push(`  慢日志 ${value.slowlogCount} 条`)
        if (value.persistence !== '') lines.push(`持久化：${value.persistence}`)
        for (const warning of value.warnings) lines.push(`警告：${warning}`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    isConcurrencySafe: () => true,
    async execute(_args, exec) {
      const runner: RedisCommandRunner = async (argv, env) => {
        // 密码由适配器放进 env 并传给子进程环境，不进 argv、不进命令行。
        const result = await runReadOnlyCommand(ctx, config, argv.map(shellQuote).join(' '), exec.signal, env)
        return result.stdout
      }
      const password = redisPasswordFromEnv(config.redisAuthEnv)
      const { data, warnings } = await inspectRedis(runner, {
        ...password === null ? {} : { password },
        thresholds: {
          fragmentation: config.redisFragmentationWarning,
          hitRate: config.redisHitRateWarning,
        },
        host: config.redisHost,
        port: config.redisPort,
      })
      if (data === null) {
        return { totalKeys: 0, slowlogCount: 0, persistence: '', warnings }
      }
      const totalKeys = data.keyspace.reduce((sum, entry) => sum + entry.keys, 0)
      const persistence = Object.entries(data.persistence)
        .map(([key, value]) => `${key}=${value}`)
        .join(',')
      return {
        ...data.version === null ? {} : { version: data.version },
        ...data.uptimeSeconds === null ? {} : { uptimeSeconds: data.uptimeSeconds },
        ...data.connectedClients === null ? {} : { connectedClients: data.connectedClients },
        ...data.usedMemoryBytes === null ? {} : { usedMemoryBytes: data.usedMemoryBytes },
        ...data.maxMemoryBytes === null ? {} : { maxMemoryBytes: data.maxMemoryBytes },
        ...data.fragmentationRatio === null ? {} : { fragmentationRatio: data.fragmentationRatio },
        ...data.hitRate === null ? {} : { hitRate: data.hitRate },
        totalKeys,
        slowlogCount: data.slowlog.length,
        persistence,
        warnings,
      }
    },
  }))
}

/**
 * 把一段文本包成可安全放进 `sh -c` 的单引号字面量。
 * @param value - 原始值。
 * @returns 已转义的单引号包裹字符串。
 */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}
