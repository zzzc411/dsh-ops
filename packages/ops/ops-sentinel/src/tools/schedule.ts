/**
 * `ops_schedule`：为某个模块创建、列出、停用定时巡检任务。
 *
 * 走 DSH 自己的 schedule 服务，不自建 cron——理由见
 * `.agents/notes/proposed/process/2026-12-03-schedule-over-systemd.md`：
 * 任务定义、投递历史、并发控制都已在 DSH 里，自建等于重写一遍还要维护两套状态。
 *
 * 任务的 title 用固定格式 `patrol:<scope>`，界面与工具靠它按模块找回来。
 */

import type { Context } from '@deepseek-ai/cordis'
import { ToolArgsError, defineTool } from '@deepseek-ai/dsh-tools'
import type { ScheduleCatalogEntry, ScheduleId, ScheduleTiming } from '@deepseek-ai/dsh-schedule'
import type {} from '@deepseek-ai/dsh-tool-schedule'
import type { ResolvedConfig } from '../config.ts'
import { KNOWN_SCOPES } from './scopes.ts'

/** 任务标题前缀。按模块查找任务时依赖它。 */
export const TITLE_PREFIX = 'patrol:'

/** 默认时区。CN 部署为主；配置文件里可覆盖。 */
export const DEFAULT_TIME_ZONE = 'Asia/Shanghai'

/**
 * 生成某个模块的定时任务标题。
 * @param scope - 模块名。
 * @returns 形如 `patrol:nginx`。
 */
export function taskTitle(scope: string): string {
  return `${TITLE_PREFIX}${scope}`
}

/**
 * 校验 cron 表达式是否为五段式 Vixie。
 *
 * 只做形状校验——具体每位是否合法由调度器判断，这里拦的是明显写错
 * （少一段、多一段、传了 `* * * * * *` 这种六段带秒的格式）。
 * @param expression - 待校验的表达式。
 * @returns 通过返回 null，否则返回原因。
 */
export function checkCronShape(expression: string): string | null {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) {
    return `cron 需要 5 段（分 时 日 月 周），收到 ${fields.length} 段：${JSON.stringify(expression)}`
  }
  for (const field of fields) {
    if (!/^[\d*/,\-]+$/.test(field)) {
      return `cron 段 ${JSON.stringify(field)} 含非法字符；只允许数字与 * / , -`
    }
  }
  return null
}

/**
 * 生成巡检提示词。
 *
 * 提示词要说清四件事：读哪个模块的经验、用什么工具、报告落到哪、什么情况才记经验。
 * **不写具体阈值**——那些属于 `module.md` 的基线，改基线不该改提示词。
 * @param scope - 模块名。
 * @param focus - 可选的关注点，来自 `config/modules.yml`。
 * @returns 投递给新会话的指令。
 */
export function patrolPrompt(scope: string, focus?: string): string {
  const scopeLine = scope === 'global'
    ? '本次是全局巡检，覆盖所有模块，按跨模块关联判断是否升级为 global/incidents。'
    : `本次只巡检 ${scope} 模块。`
  return [
    `执行一次定时巡检。${scopeLine}`,
    '',
    `1. 先调用 ops_recall，scope 用 ${scope}，读基线与已知问题。`,
    '2. 用该模块的工具取证。已记录在"已知问题"里的现象如果仍然存在，说明它是复发而不是新发现。',
    `3. 结束前调用 ops_report 写报告，scope 参数用 ${scope}。`,
    '4. 若观察到可复用的判据，调用 ops_record_lesson 记一条；证据不足就不要记。',
    ...focus === undefined || focus.trim() === '' ? [] : ['', `关注点：${focus.trim()}`],
  ].join('\n')
}

/** 由 cron 表达式构造 schema 要求的 timing。 */
function cronTiming(expression: string, timeZone: string): ScheduleTiming {
  return { kind: 'cron', cron: { expression, time_zone: timeZone } }
}

/**
 * 注册 `ops_schedule`。
 * @param ctx - 插件上下文。
 * @param config - 已解析配置。
 */
export function applyScheduleTool(ctx: Context, config: ResolvedConfig): void {
  ctx.systemPrompt.section({
    name: 'tool:ops_schedule',
    order: ctx.systemPrompt.getSectionOrder('TOOL_READ') + 45,
    text: ({ scope }) => ctx.tools.get('ops_schedule', scope) === undefined
      ? ''
      : 'Use ops_schedule to make a module patrol recur, list what recurs, or pause it. Creating a task changes what runs with nobody watching, so state the cadence and confirm the module first.',
    retirement: 'ops_schedule is no longer available.',
  })

  /** 找出某个模块已有的任务。 */
  const findTask = async (title: string): Promise<ScheduleCatalogEntry | undefined> => {
    const listed = await ctx.schedule.list({ limit: 200 })
    return listed.items.find((item) => item.title === title)
  }

  ctx.tools.register(defineTool({
    name: 'ops_schedule',
    description: 'Create, list, or pause the recurring patrol task for a module. Uses the host scheduler, so tasks survive restarts.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        description: 'One of: create, list, disable, run.',
      },
      scope: {
        type: 'string',
        description: `Module name, one of: ${KNOWN_SCOPES.join(', ')}. Required for create and disable.`,
      },
      cron: {
        type: 'string',
        description: 'create: five-field cron expression, e.g. "0 2 * * *" for 02:00 daily. Defaults to the config value.',
      },
      focus: {
        type: 'string',
        description: 'create: extra instruction appended to the patrol prompt.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', required: true },
          tasks: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                title: { type: 'string', required: true },
                active: { type: 'boolean', required: true },
                nextAt: { type: 'string' },
              },
            },
          },
          rendered: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.rendered }],
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const action = args.action.trim()
      if (action !== 'create' && action !== 'list' && action !== 'disable' && action !== 'run') {
        throw new ToolArgsError([`action must be one of create, list, disable, run; got ${JSON.stringify(args.action)}`])
      }

      if (action === 'list') {
        const listed = await ctx.schedule.list({ limit: 200 })
        const mine = listed.items.filter((item) => item.title.startsWith(TITLE_PREFIX))
        return {
          action,
          tasks: mine.map((item) => ({
            id: String(item.id),
            title: item.title,
            active: item.status === 'active',
            ...item.scheduledAt === undefined ? {} : { nextAt: String(item.scheduledAt) },
          })),
          rendered: mine.length === 0
            ? '当前没有任何模块巡检任务。'
            : [
                `共 ${mine.length} 个巡检任务：`,
                ...mine.map((item) => {
                  const state = item.status === 'active' ? '启用中' : item.status === 'paused' ? '已暂停' : '已结束'
                  const next = item.scheduledAt === undefined ? '' : `，下次 ${String(item.scheduledAt)}`
                  return `  - ${item.title}（${state}${next}）`
                }),
              ].join('\n'),
        }
      }

      const scope = args.scope?.trim()
      if (scope === undefined || !(KNOWN_SCOPES as readonly string[]).includes(scope)) {
        throw new ToolArgsError([`scope must be one of: ${KNOWN_SCOPES.join(', ')}`])
      }

      const cron = args.cron?.trim() ?? config.defaultPatrolCron
      const shapeError = checkCronShape(cron)
      if (shapeError !== null) throw new ToolArgsError([shapeError])

      const title = taskTitle(scope)
      const existing = await findTask(title)

      if (action === 'disable') {
        if (existing === undefined) {
          return { action, tasks: [], rendered: `没有找到 ${title} 的任务，无需停用。` }
        }
        await ctx.schedule.edit({
          action: 'update',
          id: existing.id,
          patch: { active: false },
        }, undefined, exec.signal)
        return {
          action,
          tasks: [{ id: String(existing.id), title, active: false }],
          rendered: `已停用 ${title}。任务保留，重新 create 即可恢复。`,
        }
      }

      if (action === 'run') {
        if (existing === undefined) {
          return { action, tasks: [], rendered: `没有找到 ${title} 的任务，无法立即执行。` }
        }
        // 手动跑一次不挪动计划的触发时刻。返回是联合类型：命中任务时是 catalog entry，
        // 找不到时带 code，已有一次在执行时也带 code。
        const outcome = await ctx.schedule.run({ id: existing.id }, exec.signal)
        const code = 'code' in outcome ? outcome.code : undefined
        if (code === 'schedule_not_found') {
          return {
            action,
            tasks: [],
            rendered: `任务 ${existing.id} 在执行前被删除，未触发。`,
          }
        }
        if (code === 'schedule_execution_pending') {
          return {
            action,
            tasks: [{ id: String(existing.id), title, active: true }],
            rendered: `已有一次 ${title} 的执行在进行中，本次未重复触发。`,
          }
        }
        return {
          action,
          tasks: [{ id: String(existing.id), title, active: true }],
          rendered: [
            `已触发 ${title} 立即执行一次。`,
            '投递会在新的会话里进行，当前会话不会收到消息。',
            '检查方式：会话列表里出现一个由该任务创建的会话。',
          ].join('\n'),
        }
      }

      const prompt = patrolPrompt(scope, args.focus)
      const timing = cronTiming(cron, config.patrolTimeZone)

      // 已存在就原地更新：避免同名任务堆积，也保住投递历史。
      if (existing !== undefined) {
        await ctx.schedule.edit({
          action: 'update',
          id: existing.id,
          patch: { active: true, prompt, timing },
        }, undefined, exec.signal)
        const after = await findTask(title)
        return {
          action,
          tasks: [{
            id: String(existing.id),
            title,
            active: true,
            ...after?.scheduledAt === undefined ? {} : { nextAt: String(after.scheduledAt) },
          }],
          rendered: `已更新并启用 ${title}：cron=${cron}（${config.patrolTimeZone}）。`,
        }
      }

      const created = await ctx.schedule.create({
        title,
        prompt,
        timing,
        // 每次投递开新会话：巡检是无状态的，复用会话会让上下文无限增长。
        target: { kind: 'new' },
      }, undefined, exec.signal)

      return {
        action,
        tasks: [{
          id: String(created.id),
          title,
          active: true,
          ...created.scheduledAt === undefined ? {} : { nextAt: String(created.scheduledAt) },
        }],
        rendered: [
          `已创建 ${title}：`,
          `  cron：${cron}（${config.patrolTimeZone}）`,
          '  目标：每次投递新建会话',
          created.scheduledAt === undefined ? '  下次运行：未计算' : `  下次运行：${String(created.scheduledAt)}`,
          '',
          '这会在无人值守时运行。确认该模块的工具已装配后再依赖它。',
        ].join('\n'),
      }
    },
  }))
}
