/**
 * configEditor 探针（纯 JS 版，供 desktop profile 加载）。
 *
 * 目的：确认 ctx.get('configEditor') 在当前 profile 是否可用，
 * 以及 entries() 里能看到哪些行。
 *
 * 装进 desktop profile 的 cordis.patch.yml，验证完删除。
 */

export const name = 'config-editor-probe'
export const inject = ['tools']

export function apply(ctx) {
  const register = ctx.tools.register

  register({
    name: 'probe_config_editor',
    description: 'Report whether ctx.get("configEditor") is reachable and list its addressable rows.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          reachable: { type: 'boolean' },
          count: { type: 'integer' },
          note: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.note }],
    },
    async execute() {
      const editor = ctx.get('configEditor')
      if (editor === undefined) {
        return { reachable: false, count: 0, note: 'ctx.get("configEditor") 返回 undefined：该服务在本 profile 不可用' }
      }
      let entries = []
      try {
        entries = editor.entries()
      } catch (error) {
        return {
          reachable: true,
          count: 0,
          note: `服务可达但 entries() 抛错：${error instanceof Error ? error.message : String(error)}`,
        }
      }
      const rows = entries.map((e) => `${e.options?.id} = ${e.options?.name}`)
      return {
        reachable: true,
        count: entries.length,
        note: [
          `configEditor 可达，documentPath = ${editor.documentPath}`,
          `entries() 共 ${entries.length} 行，前 20 行：`,
          ...rows.slice(0, 20).map((r) => `  ${r}`),
        ].join('\n'),
      }
    },
  })
}
