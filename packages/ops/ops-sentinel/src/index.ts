/**
 * ops-sentinel 插件入口。
 *
 * 这是一个 DSH function plugin：命名导出 `name` / `inject` / `Config` / `apply`，
 * 没有 default export（混用两种形态会让 Loader 丢弃 function plugin 的命名空间）。
 *
 * 本插件只使用 DSH 的公共扩展点，不修改 DSH 核心。允许依赖的 API 清单见
 * `docs/architecture.md#dsh-public-surface`。
 *
 * @module @zzzc411/ops-sentinel
 */

import type { Context } from '@deepseek-ai/cordis'
import { Config as ConfigSchema, resolveConfig } from './config.ts'
import type { Config as ConfigShape } from './config.ts'
import { applyReadLogTool } from './tools/read-log.ts'
import {
  applyInspectCertTool,
  applyInspectDiskTool,
  applyInspectProcessTool,
  applyInspectServiceTool,
} from './tools/system.ts'
import { applyInspectNginxTool } from './tools/inspect-nginx.ts'
import { applyInspectRedisTool } from './tools/inspect-redis.ts'
import { applyReportTool } from './tools/report.ts'
import { applyRecallTool } from './tools/recall.ts'
import { applyLessonTool } from './tools/lesson.ts'
import { applyTracesTool } from './tools/traces.ts'
import { applyScheduleTool } from './tools/schedule.ts'
import { applySaveConfigTool } from './tools/save-config.ts'
import { applyOpsGuard } from './policy/guard.ts'
import { applyAuditObserver } from './policy/audit.ts'
import { PATROL_PERSONA } from './persona/patrol.ts'
import { ORCHESTRATOR_PERSONA } from './persona/orchestrator.ts'

/**
 * Loader 读取的配置 schema。
 *
 * 这里用 `export type` + `export const` 的同名声明合并：
 * Loader 取运行时值 `Config`，TypeScript 侧取同名类型，`apply` 的第二个参数
 * 因此与 `cordis.patch.yml` 的字段一致。
 */
export const Config = ConfigSchema
export type Config = ConfigShape

/** Cordis 插件名，用于 Loader 诊断。 */
export const name = 'ops-sentinel'

/** 本插件依赖的服务：工具注册、system prompt 段落、shell 与文件系统 seam。 */
export const inject = ['tools', 'systemPrompt', 'shell', 'fs', 'schedule']

/**
 * 挂载 ops-sentinel：注册 8 个只读工具、1 个路径 guard、1 个审计观察器与 persona。
 * @param ctx - 插件上下文；所有注册都是 effect，随插件卸载回滚。
 * @param config - 来自 cordis.patch.yml 的配置；缺失字段由 schema 补默认值。
 */
export function apply(ctx: Context, config: ConfigShape): void {
  // 跨字段不变量在这里一次性 fail loud，而不是散落在各工具的 execute 里。
  const resolved = resolveConfig(config)

  ctx.systemPrompt.section({
    name: 'ops:persona',
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') + 1,
    text: PATROL_PERSONA,
  })

  // 编排规则单独一段：关闭编排时不进 prompt，省 token 也避免模型误用子代理。
  if (resolved.orchestratorEnabled) {
    ctx.systemPrompt.section({
      name: 'ops:orchestrator',
      order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') + 2,
      text: ORCHESTRATOR_PERSONA,
    })
  }

  // 系统层工具：磁盘、进程、服务、证书。
  applyInspectDiskTool(ctx, resolved)
  applyInspectProcessTool(ctx, resolved)
  applyInspectServiceTool(ctx, resolved)
  applyInspectCertTool(ctx, resolved)

  // 日志工具：summary 默认，raw 可选。
  applyReadLogTool(ctx, resolved)

  // 中间件适配器：只有明确启用时才注册，避免在没有该中间件的机器上
  // 让模型看到一个永远返回 warning 的工具。
  if (resolved.nginxEnabled) applyInspectNginxTool(ctx, resolved)
  if (resolved.redisEnabled) applyInspectRedisTool(ctx, resolved)

  // 报告：唯一的写操作（历史）。经验库的读写各一个工具。
  applyReportTool(ctx, resolved)
  applyRecallTool(ctx, resolved)
  applyLessonTool(ctx, resolved)
  // 链路可观测：采集用户 AI 服务的日志，按 traceId 聚合指标。
  applyTracesTool(ctx, resolved)
  // 定时巡检：走 DSH 的 schedule 服务，不自建 cron。
  applyScheduleTool(ctx, resolved)
  // 界面配置落盘：走 configEditor，写本插件的 patch 行。
  applySaveConfigTool(ctx, resolved)

  // 策略：路径白名单（单调否决）与审计（只追加）。
  applyOpsGuard(ctx, resolved)
  applyAuditObserver(ctx, {
    auditDir: resolved.auditDir,
    logger: {
      warn: (message: string): void => {
        ctx.logger.warn(message)
      },
    },
  })

  ctx.logger.info(`ops-sentinel ready: logRoots=${resolved.logRoots.join(',')} reportDir=${resolved.reportDir}`)
}
