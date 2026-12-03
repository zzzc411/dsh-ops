/**
 * `ops_read_log`：读取服务器日志。
 *
 * 两种模式：
 * - `summary`（默认）走 {@link summarizeLog} 做确定性提取，只把聚类摘要交给模型；
 * - `raw` 返回指定行范围的原文，受字节与行数上限约束。
 *
 * 设计理由见 `.agents/notes/proposed/architecture/2026-12-03-deterministic-log-extraction.md`。
 */

import type { Context } from '@deepseek-ai/cordis'
import { ToolArgsError, defineTool } from '@deepseek-ai/dsh-tools'
// 这个 import 把 `ctx.fs` 声明到 Cordis 的 Context 上。
import type {} from '@deepseek-ai/dsh-fs'
import type { LogSummary } from '../types.ts'
import { summarizeLog } from '../extract/log-summary.ts'
import type { ResolvedConfig } from '../config.ts'

/** summary 模式渲染成文本时的格式。 */
export function formatSummary(path: string, summary: LogSummary): string {
  const lines: string[] = [
    `日志摘要：${path}`,
    `总行数 ${summary.totalLines}，扫描 ${summary.scannedBytes} 字节${summary.truncatedInput ? '（输入已截断，仅读尾部）' : ''}`,
  ]
  if (summary.timeRange.earliest !== null || summary.timeRange.latest !== null) {
    lines.push(`时间范围：${summary.timeRange.earliest ?? '?'} → ${summary.timeRange.latest ?? '?'}`)
  }
  const statuses = Object.entries(summary.httpStatus)
  if (statuses.length > 0) {
    lines.push(`HTTP 状态码分布：${statuses.map(([code, count]) => `${code}=${count}`).join(', ')}`)
  }
  if (summary.errorClusters.length === 0) {
    lines.push('', '未发现错误行。')
    return lines.join('\n')
  }
  lines.push('', `错误聚类（共 ${summary.errorClusters.length} 类，按出现次数降序）：`)
  for (const cluster of summary.errorClusters) {
    const span = cluster.firstSeen === null
      ? `首次于第 ${cluster.firstLine} 行`
      : `${cluster.firstSeen} → ${cluster.lastSeen ?? cluster.firstSeen}`
    lines.push(`- [${cluster.count} 次] ${cluster.pattern}`)
    lines.push(`  ${span}；样本：${cluster.sample}`)
  }
  if (summary.topErrors.length > 0) {
    lines.push('', '最高频原始错误行：')
    for (const line of summary.topErrors) lines.push(`  ${line}`)
  }
  return lines.join('\n')
}

/** raw 模式渲染成文本时的格式。 */
export function formatRaw(path: string, offset: number, lines: readonly string[], totalLines: number, truncated: boolean): string {
  const header = `${path} 第 ${offset}-${offset + lines.length - 1} 行 / 共 ${totalLines} 行${truncated ? '（已截断）' : ''}`
  return [header, ...lines.map((line, index) => `${offset + index}\t${line}`)].join('\n')
}

/**
 * 按输入字节上限截取文本：超限时只保留尾部。
 * @param text - 完整文本。
 * @param maxBytes - 允许的字节上限。
 * @returns 截取后的文本，以及是否发生了截断。
 */
export function trimToByteBudget(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes <= maxBytes) return { text, truncated: false }
  // 从尾部按字节回退，避免切断多字节字符：先粗切再用 Buffer 校正。
  let start = text.length - maxBytes
  while (start < text.length && Buffer.byteLength(text.slice(start), 'utf8') > maxBytes) start += 1
  return { text: text.slice(start), truncated: true }
}

/**
 * 注册 `ops_read_log` 工具。
 * @param ctx - 插件上下文；注册是 effect，随插件卸载回滚。
 * @param config - 已解析的插件配置。
 */
export function applyReadLogTool(ctx: Context, config: ResolvedConfig): void {
  ctx.systemPrompt.section({
    name: 'tool:ops_read_log',
    order: ctx.systemPrompt.getSectionOrder('TOOL_READ'),
    text: ({ scope }) => ctx.tools.get('ops_read_log', scope) === undefined
      ? ''
      : 'Use ops_read_log to inspect server logs. The default summary mode clusters errors deterministically and returns counts, time ranges, and samples — prefer it. Switch to raw mode with offset/limit only when you need the exact lines around one finding.',
    retirement: 'ops_read_log is no longer available. Log inspection guidance no longer applies.',
  })

  ctx.tools.register(defineTool({
    name: 'ops_read_log',
    description: 'Read a server log. Modes: "summary" (default) returns clustered error counts and samples without raw text; "raw" returns a line window bounded by byte and line caps.',
    parameters: {
      path: { type: 'string', required: true, description: `Absolute path under one of: ${config.logRoots.join(', ')}` },
      mode: { type: 'string', description: 'Either "summary" (default) or "raw".' },
      offset: { type: 'number', description: 'raw only: 1-based first line. Defaults to 1.' },
      limit: { type: 'number', description: `raw only: max lines. Defaults to ${config.readMaxLines}.` },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', required: true },
          mode: { type: 'string', required: true },
          truncated: { type: 'boolean', required: true },
          bytes: { type: 'integer', required: true },
          totalLines: { type: 'integer', required: true },
          errorClusterCount: { type: 'integer', required: true },
          httpStatus: { type: 'string', required: true },
          earliest: { type: 'string', required: true },
          latest: { type: 'string', required: true },
          lines: { type: 'array', items: { type: 'string' } },
        },
      },
      render: (_args, value) => {
        if (value.mode === 'summary') {
          const header = [
            `日志摘要：${value.path}`,
            `总行数 ${value.totalLines}，扫描 ${value.bytes} 字节${value.truncated ? '（输入已截断，仅读尾部）' : ''}`,
            `时间范围：${value.earliest === '' ? '?' : value.earliest} → ${value.latest === '' ? '?' : value.latest}`,
          ]
          if (value.httpStatus !== '') header.push(`HTTP 状态码分布：${value.httpStatus}`)
          header.push('', value.errorClusterCount === 0
            ? '未发现错误行。'
            : `错误聚类 ${value.errorClusterCount} 类，明细见下方结构化字段。`)
          return [{ type: 'text', text: header.join('\n') }]
        }
        return [{ type: 'text', text: formatRaw(value.path, 1, value.lines ?? [], value.totalLines, value.truncated) }]
      },
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const path = args.path
      if (path.trim().length === 0) throw new ToolArgsError(['path must be a non-empty string'])
      const mode = args.mode ?? 'summary'
      if (mode !== 'summary' && mode !== 'raw') {
        throw new ToolArgsError([`mode must be "summary" or "raw", got ${JSON.stringify(mode)}`])
      }

      const target = await ctx.fs.resolve(path, { signal: exec.signal })
      const raw = await ctx.fs.readText(target, exec.signal)

      if (mode === 'summary') {
        const trimmed = trimToByteBudget(raw, config.extractMaxInputBytes)
        const summary = summarizeLog(trimmed.text, {
          truncatedInput: trimmed.truncated,
          scannedBytes: Buffer.byteLength(trimmed.text, 'utf8'),
        })
        return {
          path,
          mode,
          truncated: trimmed.truncated,
          bytes: Buffer.byteLength(trimmed.text, 'utf8'),
          totalLines: summary.totalLines,
          errorClusterCount: summary.errorClusters.length,
          httpStatus: Object.entries(summary.httpStatus).map(([c, n]) => `${c}=${n}`).join(','),
          earliest: summary.timeRange.earliest ?? '',
          latest: summary.timeRange.latest ?? '',
          lines: summary.errorClusters.map((cluster) =>
            `[${cluster.count}x] ${cluster.pattern} | ${cluster.firstSeen ?? `第${cluster.firstLine}行`} → ${cluster.lastSeen ?? '?'} | 样本: ${cluster.sample}`),
        }
      }

      const allLines = raw.split('\n')
      const offset = args.offset === undefined ? 1 : Math.max(1, Math.trunc(args.offset))
      const limit = args.limit === undefined ? config.readMaxLines : Math.max(1, Math.trunc(args.limit))
      const cappedLimit = Math.min(limit, config.readMaxLines)
      const window = allLines.slice(offset - 1, offset - 1 + cappedLimit)
      // 字节上限独立于行数上限：超长行仍然可能撑爆。
      const byteTrimmed = trimToByteBudget(window.join('\n'), config.readMaxBytes)
      const lines = byteTrimmed.text.split('\n')
      const truncated = byteTrimmed.truncated || offset - 1 + window.length < allLines.length
      return {
        path,
        mode,
        truncated,
        bytes: Buffer.byteLength(byteTrimmed.text, 'utf8'),
        totalLines: allLines.length,
        errorClusterCount: 0,
        httpStatus: '',
        earliest: '',
        latest: '',
        lines: lines.map((line, index) => `${offset + index}\t${line}`),
      }
    },
  }))
}
