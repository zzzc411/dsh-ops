/**
 * configEditor 数据通道探针。
 *
 * 用 ctx.get() 访问可选服务，这样服务不存在时插件仍会加载，
 * 我们能从工具返回里看到真实原因，而不是插件静默 pending。
 */

import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'config-editor-probe'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'probe_edit_config',
    description: 'Inspect configEditor availability and optionally write a probe marker.',
    parameters: {
      marker: { type: 'string', description: 'Value to write; omit to only inspect.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          note: { type: 'string', required: true },
        },
      },
      render: (_a, v) => [{ type: 'text', text: v.note }],
    },
    isConcurrencySafe: () => false,
    async execute(args) {
      const editor = ctx.get('configEditor')
      if (editor === undefined) {
        return { ok: false, note: 'ctx.get("configEditor") 返回 undefined——该服务在本 profile 未提供' }
      }

      const entries = editor.entries()
      const names = entries.map((e) => `${e.options?.id}=${e.options?.name}`)
      const mine = entries.find((e) => String(e.options?.name ?? '').includes('ops-sentinel'))

      if (args.marker === undefined) {
        return {
          ok: true,
          note: [
            `configEditor 可用，documentPath=${editor.documentPath}`,
            `entries() 返回 ${entries.length} 行`,
            ...names.slice(0, 12).map((n) => `  ${n}`),
            mine === undefined ? '其中没有 ops-sentinel 行' : '其中有 ops-sentinel 行',
          ].join('\n'),
        }
      }

      if (mine === undefined) {
        return { ok: false, note: `entries() 里没有 ops-sentinel。共 ${entries.length} 行：${names.join(' | ')}` }
      }

      try {
        await editor.edit(mine, (current) => ({ ...current, probeMarker: args.marker }))
        return { ok: true, note: `已写入 probeMarker=${args.marker} 到 ${editor.documentPath}` }
      } catch (error) {
        return { ok: false, note: `edit 失败：${error instanceof Error ? error.message : String(error)}` }
      }
    },
  }))
}
