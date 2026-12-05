/**
 * configEditor 数据通道探针（第 3 版）。
 *
 * 上一版的错误：`absent` 状态被误读成"服务不存在"。
 * 实际上 Config.status 的 `absent` 意思是"插件在运行，但没有 Config schema"，
 * 与"服务是否提供"无关。
 *
 * 本版用 ctx.get() 访问服务（不用 inject 硬依赖），这样即使服务缺失插件也能加载，
 * 并在工具返回里如实报告。
 */

import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'config-editor-probe'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'probe_edit_config',
    description: 'Report whether configEditor is reachable and list its addressable rows; write a marker when asked.',
    parameters: {
      marker: { type: 'string', description: 'Value to write into a probe field; omit to only inspect.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          reachable: { type: 'boolean', required: true },
          entriesCount: { type: 'integer', required: true },
          hasOpsSentinel: { type: 'boolean', required: true },
          note: { type: 'string', required: true },
        },
      },
      render: (_a, v) => [{ type: 'text', text: v.note }],
    },
    isConcurrencySafe: () => false,
    async execute(args) {
      const editor = ctx.get('configEditor')
      if (editor === undefined) {
        return { reachable: false, entriesCount: 0, hasOpsSentinel: false, note: 'ctx.get("configEditor") 返回 undefined' }
      }

      const entries = editor.entries()
      const names = entries.map((e) => `${e.options?.id} = ${e.options?.name}`)
      const mine = entries.find((e) => String(e.options?.name ?? '').includes('ops-sentinel'))

      if (args.marker === undefined) {
        return {
          reachable: true,
          entriesCount: entries.length,
          hasOpsSentinel: mine !== undefined,
          note: [
            `configEditor 可达。documentPath = ${editor.documentPath}`,
            `entries() 共 ${entries.length} 行，前 15 行：`,
            ...names.slice(0, 15).map((n) => `  ${n}`),
            mine === undefined ? '→ 其中没有 ops-sentinel' : `→ 有 ops-sentinel：${mine.options?.id}`,
          ].join('\n'),
        }
      }

      if (mine === undefined) {
        return {
          reachable: true,
          entriesCount: entries.length,
          hasOpsSentinel: false,
          note: `entries() 里没有 ops-sentinel。共 ${entries.length} 行：${names.join(' | ')}`,
        }
      }

      try {
        await editor.edit(mine, (current) => ({ ...current, probeMarker: args.marker }))
        return {
          reachable: true,
          entriesCount: entries.length,
          hasOpsSentinel: true,
          note: `已写入 probeMarker=${args.marker} 到 ${editor.documentPath}`,
        }
      } catch (error) {
        return {
          reachable: true,
          entriesCount: entries.length,
          hasOpsSentinel: true,
          note: `edit 失败：${error instanceof Error ? error.message : String(error)}`,
        }
      }
    },
  }))
}
