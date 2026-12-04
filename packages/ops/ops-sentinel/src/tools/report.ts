/**
 * `ops_report`：把巡检结论写成 Markdown 报告并归档。
 *
 * 这是本插件唯一会写文件的能力，写入范围由 `config.reportDir` 限定。
 * 目录结构为 `{reportDir}/{YYYY-MM-DD}/{HH-mm-ss}_{slug}.md`，当日的 `index.md` 追加一行。
 */

import { mkdir, readFile, appendFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { ToolArgsError, defineTool } from '@deepseek-ai/dsh-tools'
import type { Finding } from '../types.ts'
import type { ResolvedConfig } from '../config.ts'
import { KNOWN_SCOPES } from './scopes.ts'

/** 严重程度的排序权重，数字越小越靠前。 */
const SEVERITY_ORDER: Record<Finding['severity'], number> = { P0: 0, P1: 1, P2: 2, P3: 3 }

/**
 * 把标题转成适合文件名的 slug：保留字母数字与连字符，其余折叠。
 * @param title - 报告标题。
 * @returns 非空的 slug，最长 60 字符。
 */
export function slugify(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
  return slug.length > 0 ? slug : 'report'
}

/** 把时刻格式化为 `YYYY-MM-DD`。 */
export function dateStamp(now: Date): string {
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** 把时刻格式化为 `HH-mm-ss`。 */
export function timeStamp(now: Date): string {
  const hour = String(now.getHours()).padStart(2, '0')
  const minute = String(now.getMinutes()).padStart(2, '0')
  const second = String(now.getSeconds()).padStart(2, '0')
  return `${hour}-${minute}-${second}`
}

/**
 * 渲染报告的 Markdown 正文。
 * @param title - 报告标题。
 * @param findings - 发现的问题列表。
 * @param now - 生成时刻。
 * @returns 完整的 Markdown 文本。
 */
export function renderReport(title: string, findings: readonly Finding[], now: Date): string {
  const sorted = [...findings].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
  const counts = { P0: 0, P1: 0, P2: 0, P3: 0 }
  for (const finding of sorted) counts[finding.severity] += 1

  const lines: string[] = [
    `# ${title}`,
    '',
    `生成时间：${now.toISOString()}`,
    '',
    '## 摘要',
    '',
    `- 发现问题：${sorted.length} 个（P0 ${counts.P0} / P1 ${counts.P1} / P2 ${counts.P2} / P3 ${counts.P3}）`,
    '- 本报告由只读巡检 agent 生成，所有修复建议需人工执行。',
    '',
  ]

  if (sorted.length === 0) {
    lines.push('## 结论', '', '本次巡检未发现问题。', '')
  } else {
    lines.push('## 问题明细', '')
    for (const finding of sorted) {
      lines.push(`### ${finding.severity} — ${finding.title}`, '')
      lines.push(`- 证据：${finding.evidence}`)
      lines.push(`- 建议：${finding.suggestion}`, '')
    }
  }

  lines.push('---', '', '*本 agent 为只读模式，未对服务器做任何修改。*', '')
  return lines.join('\n')
}

/** 当日索引文件的表头。 */
const INDEX_HEADER = '# 巡检报告索引\n\n| 时间 | 标题 | 文件 |\n| --- | --- | --- |\n'

/**
 * 确保当日 index.md 存在且以表头开头，然后追加一行。
 *
 * 文件存在但首行不是标题时（被外部写坏、或被别的东西占用），**整体重写**：
 * 保留原内容但把它放到表头之后，这样 Markdown 的第一行始终是标题。
 * 单纯 `appendFile(header + row)` 会把表头接到坏行后面，首行依旧不是标题。
 * @param indexPath - index 文件路径。
 * @param row - 要追加的表格行。
 */
export async function appendIndexRow(indexPath: string, row: string): Promise<void> {
  let existing: string
  try {
    existing = await readFile(indexPath, 'utf8')
  } catch {
    await writeFile(indexPath, INDEX_HEADER + row, { encoding: 'utf8' })
    return
  }
  if (existing.startsWith('# ')) {
    // 正常路径：只追加一行。
    const separator = existing.endsWith('\n') ? '' : '\n'
    await appendFile(indexPath, `${separator}${row}`, { encoding: 'utf8' })
    return
  }
  // 文件不以标题开头：整体重写成"表头 + 原内容 + 新行"，保住原内容。
  const preserved = existing.length > 0 ? `${existing}${existing.endsWith('\n') ? '' : '\n'}` : ''
  await writeFile(indexPath, `${INDEX_HEADER}${preserved}${row}`, { encoding: 'utf8' })
}

/**
 * 注册 `ops_report` 工具。
 * @param ctx - 插件上下文。
 * @param config - 已解析配置。
 */
export function applyReportTool(ctx: Context, config: ResolvedConfig): void {
  ctx.systemPrompt.section({
    name: 'tool:ops_report',
    order: ctx.systemPrompt.getSectionOrder('TOOL_READ') + 20,
    text: ({ scope }) => ctx.tools.get('ops_report', scope) === undefined
      ? ''
      : 'Finish a patrol by calling ops_report once with every finding. Each finding needs evidence naming the tool and the observed value. The report is the only file this agent writes.',
    retirement: 'ops_report is no longer available.',
  })

  ctx.tools.register(defineTool({
    name: 'ops_report',
    description: 'Write a Markdown patrol report under the configured reports directory and append it to that day index. Findings are sorted by severity.',
    parameters: {
      scope: {
        type: 'string',
        description: `Which module this report belongs to. One of: ${KNOWN_SCOPES.join(', ')}. Omit for a global report covering several modules.`,
      },
      title: { type: 'string', required: true, description: 'Report title, also used for the file slug.' },
      findings: {
        type: 'array',
        required: true,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            severity: { type: 'string', required: true, description: 'One of P0, P1, P2, P3.' },
            title: { type: 'string', required: true, description: 'One-line problem statement.' },
            evidence: { type: 'string', required: true, description: 'Which tool observed what value.' },
            suggestion: { type: 'string', required: true, description: 'Recommended human action.' },
          },
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          reportPath: { type: 'string', required: true },
          indexPath: { type: 'string', required: true },
          scope: { type: 'string', required: true },
          findingsCount: { type: 'integer', required: true },
          bytes: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [
        { type: 'text', text: `报告已写入 ${value.reportPath}（${value.findingsCount} 条发现，${value.bytes} 字节）\n索引：${value.indexPath}` },
      ],
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      if (args.title.trim().length === 0) throw new ToolArgsError(['title must be a non-empty string'])
      if (args.findings.length === 0) {
        // 空报告也是有价值的结论（"本次巡检无问题"），允许写入。
      }
      const validated: Finding[] = args.findings.map((raw, index) => {
        const severity = raw.severity.trim().toUpperCase()
        if (severity !== 'P0' && severity !== 'P1' && severity !== 'P2' && severity !== 'P3') {
          throw new ToolArgsError([`findings[${index}].severity must be P0..P3, got ${JSON.stringify(raw.severity)}`])
        }
        if (raw.evidence.trim().length === 0) {
          throw new ToolArgsError([`findings[${index}].evidence must be non-empty`])
        }
        return { severity, title: raw.title, evidence: raw.evidence, suggestion: raw.suggestion }
      })

      exec.signal.throwIfAborted()
      const now = new Date()
      const day = dateStamp(now)

      // scope 决定落到哪棵子树：
      //   省略 → {workspaceRoot}/global/reports
      //   指定 → {workspaceRoot}/modules/<scope>/reports
      // scope 只接受 `[a-z0-9-]`，杜绝路径穿越。
      const scope = args.scope === undefined ? 'global' : args.scope.trim()
      if (!(KNOWN_SCOPES as readonly string[]).includes(scope)) {
        throw new ToolArgsError([`scope must be one of: ${KNOWN_SCOPES.join(', ')}, got ${JSON.stringify(args.scope)}`])
      }
      const baseDir = scope === 'global'
        ? `${config.workspaceRoot}/global/reports`
        : `${config.workspaceRoot}/modules/${scope}/reports`
      const dayDir = join(baseDir, day)
      const fileName = `${timeStamp(now)}_${slugify(args.title)}.md`
      const reportPath = join(dayDir, fileName)
      const indexPath = join(dayDir, 'index.md')
      const markdown = renderReport(args.title, validated, now)

      await mkdir(dayDir, { recursive: true })
      await writeFile(reportPath, markdown, { encoding: 'utf8', signal: exec.signal })
      await appendIndexRow(indexPath, `| ${timeStamp(now)} | ${args.title} | [${fileName}](./${fileName}) |\n`)

      return {
        reportPath,
        indexPath,
        scope,
        findingsCount: validated.length,
        bytes: Buffer.byteLength(markdown, 'utf8'),
      }
    },
  }))
}
