/**
 * `ops_inspect_nginx`：读 nginx 配置与连接状态。
 *
 * 采集与解析在 `../adapters/nginx.ts`；本文件只负责把它接到 DSH 的 shell 上、
 * 转成工具输出 schema、渲染成模型可读文本。
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ResolvedConfig } from '../config.ts'
import { inspectNginx } from '../adapters/nginx.ts'
import type { NginxCommandRunner } from '../adapters/nginx.ts'
import { runReadOnlyCommand } from './shell.ts'

/**
 * 注册 `ops_inspect_nginx`。
 * @param ctx - 插件上下文。
 * @param config - 已解析配置。
 */
export function applyInspectNginxTool(ctx: Context, config: ResolvedConfig): void {
  ctx.systemPrompt.section({
    name: 'tool:ops_inspect_nginx',
    order: ctx.systemPrompt.getSectionOrder('TOOL_READ') + 30,
    text: ({ scope }) => ctx.tools.get('ops_inspect_nginx', scope) === undefined
      ? ''
      : 'Use ops_inspect_nginx to read the effective nginx configuration and, when stub_status is enabled, live connection counts.',
    retirement: 'ops_inspect_nginx is no longer available.',
  })

  ctx.tools.register(defineTool({
    name: 'ops_inspect_nginx',
    description: 'Report nginx version, worker settings, upstream blocks, log paths, and stub_status counters when that endpoint is enabled.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          version: { type: 'string' },
          workerProcesses: { type: 'string' },
          workerConnections: { type: 'integer' },
          upstreams: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                servers: {
                  type: 'array',
                  required: true,
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      address: { type: 'string', required: true },
                      backup: { type: 'boolean', required: true },
                      down: { type: 'boolean', required: true },
                    },
                  },
                },
              },
            },
          },
          accessLogs: { type: 'array', required: true, items: { type: 'string' } },
          errorLogs: { type: 'array', required: true, items: { type: 'string' } },
          activeConnections: { type: 'integer' },
          requests: { type: 'integer' },
          warnings: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args, value) => {
        const lines = ['nginx 巡检：']
        if (value.version !== undefined) lines.push(`  版本 ${value.version}`)
        if (value.workerProcesses !== undefined) lines.push(`  worker_processes ${value.workerProcesses}`)
        if (value.workerConnections !== undefined) lines.push(`  worker_connections ${value.workerConnections}`)
        for (const upstream of value.upstreams) {
          const members = upstream.servers
            .map((s) => `${s.address}${s.backup ? '(backup)' : ''}${s.down ? '(down)' : ''}`)
            .join(', ')
          lines.push(`  upstream ${upstream.name}: ${members === '' ? '（无成员）' : members}`)
        }
        if (value.activeConnections !== undefined) lines.push(`  active connections ${value.activeConnections}`)
        if (value.requests !== undefined) lines.push(`  累计请求 ${value.requests}`)
        for (const warning of value.warnings) lines.push(`警告：${warning}`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    isConcurrencySafe: () => true,
    async execute(_args, exec) {
      // 适配器只负责"跑什么命令、怎么解析"；真正的执行器由这里注入，
      // 这样适配器不依赖 ctx，可以用假 runner 单测。
      const runner: NginxCommandRunner = async (argv) => {
        const result = await runReadOnlyCommand(ctx, config, argv.join(' '), exec.signal)
        // nginx 把版本写进 stderr，调用方会合并两个流。
        return `${result.stdout}${result.stderr}`
      }
      const { data, warnings } = await inspectNginx(runner, {
        stubStatusUrl: config.nginxStatusUrl,
      })
      if (data === null) {
        return { upstreams: [], accessLogs: [], errorLogs: [], warnings }
      }
      return {
        ...data.version === null ? {} : { version: data.version },
        ...data.workerProcesses === null ? {} : { workerProcesses: data.workerProcesses },
        ...data.workerConnections === null ? {} : { workerConnections: data.workerConnections },
        upstreams: data.upstreams,
        accessLogs: data.accessLogs,
        errorLogs: data.errorLogs,
        ...data.stubStatus === null ? {} : { activeConnections: data.stubStatus.active, requests: data.stubStatus.requests },
        warnings,
      }
    },
  }))
}
