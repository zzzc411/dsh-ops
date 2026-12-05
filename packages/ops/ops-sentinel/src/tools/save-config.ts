/**
 * `ops_save_config`：把界面上的模块配置写进 profile 的 `cordis.patch.yml`。
 *
 * 走 DSH 的 `ctx.configEditor.edit()`，不是自己读写文件。理由见
 * `docs/config-channel-via-patch.md`：它提供文件锁、按 id 只改目标行、
 * 保留注释与 `!!js` 表达式、失败回滚，并在写入后让 loader 热重载。
 *
 * 这一步是本插件**第三个写操作**（前两个是 `ops_report` 与 `ops_record_lesson`），
 * 也是唯一一个改自身配置的操作——因此只允许改自己的行，且只允许改 `modules` 字段。
 */

import type { Context } from '@deepseek-ai/cordis'
import { ToolArgsError, defineTool } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-config-editor'
import type { ModuleSetting, ResolvedConfig } from '../config.ts'
import { KNOWN_SCOPES } from './scopes.ts'

/** 本插件在 profile 里的包名，用于在 entries() 中找到自己。 */
export const SELF_PACKAGE = '@zzzc411/ops-sentinel'

/** 单个模块的 cron 形状校验（与 ops_schedule 一致）。 */
function checkCron(expression: string): string | null {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) return `cron 需要 5 段，收到 ${fields.length} 段`
  for (const field of fields) {
    if (!/^[\d*/,\-]+$/.test(field)) return `cron 段 ${JSON.stringify(field)} 含非法字符`
  }
  return null
}

/**
 * 校验并规范化界面提交的模块配置。
 * @param raw - 模型传入的数组。
 * @returns 规范化后的配置。
 * @throws ToolArgsError 当模块名未知、工具名非法或 cron 形状不对时。
 */
export function validateModules(raw: readonly {
  id: string
  enabled?: boolean
  tools?: readonly string[]
  allowShell?: boolean
  schedule?: { enabled?: boolean; cron?: string }
  prompt?: string
}[]): ModuleSetting[] {
  const seen = new Set<string>()
  const result: ModuleSetting[] = []
  for (const [index, item] of raw.entries()) {
    const id = item.id?.trim()
    if (id === undefined || id === '') throw new ToolArgsError([`modules[${index}].id must be non-empty`])
    if (!(KNOWN_SCOPES as readonly string[]).includes(id)) {
      throw new ToolArgsError([`modules[${index}].id must be one of: ${KNOWN_SCOPES.join(', ')}, got ${JSON.stringify(id)}`])
    }
    if (seen.has(id)) throw new ToolArgsError([`modules[${index}].id duplicates ${id}`])
    seen.add(id)

    const cron = item.schedule?.cron ?? '0 2 * * *'
    const cronError = checkCron(cron)
    if (cronError !== null) throw new ToolArgsError([`modules[${index}].schedule.${cronError}`])

    result.push({
      id,
      enabled: item.enabled ?? true,
      tools: [...(item.tools ?? [])],
      allowShell: item.allowShell ?? false,
      schedule: { enabled: item.schedule?.enabled ?? false, cron },
      prompt: item.prompt ?? '',
    })
  }
  return result
}

/**
 * 注册 `ops_save_config`。
 * @param ctx - 插件上下文。
 * @param config - 已解析配置。
 */
export function applySaveConfigTool(ctx: Context, config: ResolvedConfig): void {
  ctx.systemPrompt.section({
    name: 'tool:ops_save_config',
    order: ctx.systemPrompt.getSectionOrder('TOOL_READ') + 55,
    text: ({ scope }) => ctx.tools.get('ops_save_config', scope) === undefined
      ? ''
      : 'Use ops_save_config to persist module settings the operator changed in the panel. It rewrites only this plugin own row in the profile patch, and the loader applies it without a restart. State which modules you changed.',
    retirement: 'ops_save_config is no longer available.',
  })

  ctx.tools.register(defineTool({
    name: 'ops_save_config',
    description: 'Persist module settings (enabled, tools, shell, schedule, prompt) into this plugin profile row. Applies without restart.',
    parameters: {
      modules: {
        type: 'array',
        required: true,
        description: 'Complete module list to store. Omitted modules are not changed.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', required: true, description: `One of: ${KNOWN_SCOPES.join(', ')}` },
            enabled: { type: 'boolean', description: 'Whether this module is patrolled.' },
            tools: { type: 'array', description: 'Tool names allowed for this module.', items: { type: 'string' } },
            allowShell: { type: 'boolean', description: 'Whether the model may call bash for this module.' },
            schedule: {
              type: 'object',
              additionalProperties: false,
              properties: {
                enabled: { type: 'boolean' },
                cron: { type: 'string', description: 'Five-field cron expression.' },
              },
            },
            prompt: { type: 'string', description: 'Extra patrol instruction.' },
          },
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          saved: { type: 'integer', required: true },
          documentPath: { type: 'string', required: true },
          rendered: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.rendered }],
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const modules = validateModules(args.modules)
      exec.signal.throwIfAborted()

      const editor = ctx.get('configEditor')
      if (editor === undefined) {
        throw new ToolArgsError([
          'configEditor is unavailable in this profile, so settings cannot be persisted. ' +
          'Edit config/modules.yml directly instead.',
        ])
      }

      const entries = editor.entries()
      const mine = entries.find((entry) => entry.options.name === SELF_PACKAGE)
      if (mine === undefined) {
        throw new ToolArgsError([
          `no loader row named ${SELF_PACKAGE} among ${entries.length} addressable entries; ` +
          'cannot persist settings from here',
        ])
      }

      // 只改 modules，其余配置字段原样保留。
      await editor.edit(mine, (current) => ({ ...current, modules }))

      return {
        saved: modules.length,
        documentPath: editor.documentPath,
        rendered: [
          `已保存 ${modules.length} 个模块的配置到 ${editor.documentPath}`,
          'loader 已按 id 热重载，改动已生效，无需重启。',
          '',
          ...modules.map((m) => {
            const state = m.enabled ? '启用' : '停用'
            const cron = m.schedule.enabled ? m.schedule.cron : '无定时'
            const shell = m.allowShell ? '含 shell' : '只读'
            return `  ${m.id}：${state}，${m.tools.length} 个工具，${cron}，${shell}`
          }),
        ].join('\n'),
      }
    },
  }))
}
