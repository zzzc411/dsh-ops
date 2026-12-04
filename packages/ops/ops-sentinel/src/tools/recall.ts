/**
 * `ops_recall`：读某个模块的基线与近期经验，作为巡检的上下文。
 *
 * 只读，是经验库的"检索"半边。写入由 `lesson.ts` 负责。
 *
 * 设计见 `docs/plan-workspace-and-observability.md` 的 Phase B。
 */

import { readFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-fs'
import type { ResolvedConfig } from '../config.ts'
import { parseModuleCard, type ModuleCard } from '../extract/lessons.ts'
import { KNOWN_SCOPES } from './scopes.ts'

/** 一个模块的检索结果。 */
export interface RecallResult {
  /** 模块名。 */
  scope: string
  /** 卡片标题；`module.md` 不存在时为 null。 */
  title: string | null
  /** 基线行。 */
  baseline: readonly string[]
  /** 已知问题行。 */
  knownIssues: readonly string[]
  /** 近期经验的文件名，最多取最近 N 条。 */
  lessons: readonly { name: string; title: string; body: string }[]
  /** 读不到 `module.md` 时的说明。 */
  note: string | null
}

/**
 * 从 markdown 里抽出经验条目的标题与正文摘要。
 * @param markdown - 经验文件全文。
 * @returns 标题与去掉 front matter 后的正文前几行。
 */
export function extractLessonBody(markdown: string): { title: string; body: string } {
  const titleMatch = /^#\s+(.+)$/m.exec(markdown)
  const title = titleMatch === null ? '(无标题)' : titleMatch[1]!.trim()
  const evidenceMatch = /^## 判据\s*\n([\s\S]*?)(?=^## |$(?![\s\S]))/m.exec(markdown)
  const body = (evidenceMatch?.[1] ?? markdown)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .slice(0, 6)
    .join('\n')
  return { title, body }
}

/**
 * 读一个模块的卡片与近期经验。
 *
 * 分两步：先读 `module.md` 拿基线与已知问题，再按卡片里"近期经验"列出的文件名
 * 逐个读正文。文件名来自卡片而不是扫目录——这样经验库的内容是**显式引用**的，
 * 不会因为某个文件被删而在上下文里出现悬空条目。
 * @param readFile - 读文件的函数，注入以便测试。
 * @param workspaceRoot - 工作区根。
 * @param scope - 模块名。
 * @param maxLessons - 最多读几条经验。
 * @returns 检索结果。
 */
export async function recallModule(
  readFile: (path: string) => Promise<string>,
  workspaceRoot: string,
  scope: string,
  maxLessons: number,
): Promise<RecallResult> {
  const cardPath = scope === 'global'
    ? `${workspaceRoot}/global/README.md`
    : `${workspaceRoot}/modules/${scope}/module.md`

  let markdown: string
  try {
    markdown = await readFile(cardPath)
  } catch {
    return {
      scope,
      title: null,
      baseline: [],
      knownIssues: [],
      lessons: [],
      note: `没有找到 ${cardPath}。先跑 scripts/init-workspace.sh 建目录，或确认模块名拼写。`,
    }
  }

  const card: ModuleCard = parseModuleCard(markdown)
  const dir = scope === 'global' ? `${workspaceRoot}/global` : `${workspaceRoot}/modules/${scope}`
  const names = card.recentLessons.slice(-maxLessons).reverse()

  const lessons: { name: string; title: string; body: string }[] = []
  for (const name of names) {
    try {
      const body = await readFile(`${dir}/lessons/${name}`)
      const extracted = extractLessonBody(body)
      lessons.push({ name, title: extracted.title, body: extracted.body })
    } catch {
      // 卡片引用了不存在的文件：跳过，但让调用方知道卡片有过期引用。
      lessons.push({ name, title: '(文件缺失)', body: `卡片引用了 lessons/${name}，但文件不存在。` })
    }
  }

  return {
    scope,
    title: card.title,
    baseline: card.baseline,
    knownIssues: card.knownIssues,
    lessons,
    note: null,
  }
}

/**
 * 注册 `ops_recall`。
 * @param ctx - 插件上下文。
 * @param config - 已解析配置。
 */
export function applyRecallTool(ctx: Context, config: ResolvedConfig): void {
  ctx.systemPrompt.section({
    name: 'tool:ops_recall',
    order: ctx.systemPrompt.getSectionOrder('TOOL_READ') - 5,
    text: ({ scope }) => ctx.tools.get('ops_recall', scope) === undefined
      ? ''
      : 'Before inspecting a module, call ops_recall for it. It returns the module baseline, its known problems, and recent lessons. Use them to tell a new problem from a recurrence, and do not re-report a known problem as new.',
    retirement: 'ops_recall is no longer available.',
  })

  ctx.tools.register(defineTool({
    name: 'ops_recall',
    description: 'Read one module baseline, known problems, and recent lessons before inspecting it.',
    parameters: {
      scope: {
        type: 'string',
        required: true,
        description: `One of: ${KNOWN_SCOPES.join(', ')}`,
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          scope: { type: 'string', required: true },
          title: { type: 'string' },
          baselineCount: { type: 'integer', required: true },
          knownIssueCount: { type: 'integer', required: true },
          lessons: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                title: { type: 'string', required: true },
                summary: { type: 'string', required: true },
              },
            },
          },
          note: { type: 'string' },
          rendered: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.rendered }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const scope = args.scope.trim()
      if (!(KNOWN_SCOPES as readonly string[]).includes(scope)) {
        throw new ToolArgsError([`scope must be one of: ${KNOWN_SCOPES.join(', ')}`])
      }

      // 用 node:fs 而不是 ctx.fs：`ctx.fs` 在 fs-sandbox 下受 writableRoots
      // 约束（session 的 working directory），而经验库在 /var/dsh-ops 下，
      // 不在那个根里。读也走同一条路径，避免"能读不能写"的不一致。
      const result = await recallModule(
        async (path) => readFile(path, 'utf8'),
        config.workspaceRoot,
        scope,
        config.recallMaxLessons,
      )

      const lines: string[] = [`经验召回：${scope}${result.title === null ? '' : `（${result.title}）`}`]
      if (result.note !== null) {
        lines.push('', result.note)
      } else {
        lines.push('', `基线（${result.baseline.length} 条）：`)
        if (result.baseline.length === 0) lines.push('  （尚未确认，首轮巡检后由人工填入）')
        for (const row of result.baseline) lines.push(`  ${row}`)

        lines.push('', `已知问题（${result.knownIssues.length} 条）：`)
        if (result.knownIssues.length === 0) lines.push('  （无）')
        for (const row of result.knownIssues) lines.push(`  ${row}`)

        lines.push('', `近期经验（${result.lessons.length} 条）：`)
        if (result.lessons.length === 0) lines.push('  （无）')
        for (const lesson of result.lessons) {
          lines.push(`  - ${lesson.title}（lessons/${lesson.name}）`)
          if (lesson.body !== '') lines.push(`    ${lesson.body.split('\n').join(' ').slice(0, 200)}`)
        }
      }

      return {
        scope,
        ...result.title === null ? {} : { title: result.title },
        baselineCount: result.baseline.length,
        knownIssueCount: result.knownIssues.length,
        lessons: result.lessons.map((l) => ({ name: l.name, title: l.title, summary: l.body.slice(0, 300) })),
        ...result.note === null ? {} : { note: result.note },
        rendered: lines.join('\n'),
      }
    },
  }))
}
