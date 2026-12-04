/**
 * `ops_record_lesson`：把一条经验写进模块的经验库。
 *
 * 这是本插件**第二个写操作**（第一个是 `ops_report`），写入范围由 guard 限定在
 * `workspace/{modules/<模块>,global}/lessons/` 与对应的 `module.md`。
 *
 * 三条硬约束：
 *   1. 不覆盖已有经验文件——同名时换后缀，绝不改历史；
 *   2. 只往 `module.md` 的"近期经验"与"已知问题"追加行，不动基线；
 *   3. 没有证据的经验不写——`evidence` 为空直接拒绝。
 *
 * 设计见 `docs/plan-workspace-and-observability.md` 的 Phase B。
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { ToolArgsError, defineTool } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-fs'
import type { ResolvedConfig } from '../config.ts'
import {
  appendKnownIssue,
  appendLessonLink,
  lessonFileName,
  renderLesson,
  type LessonKind,
} from '../extract/lessons.ts'
import { KNOWN_SCOPES } from './scopes.ts'

/** 允许的分类。 */
const KINDS: readonly LessonKind[] = ['diagnosis', 'baseline', 'procedure']

/** 经验标题的最大长度，超出截断——它会成为文件名的一部分。 */
const MAX_TITLE = 80

/**
 * 找到一个不冲突的文件名。
 *
 * 同一分钟写两条同标题经验时，第一次得到 `x.md`，第二次得到 `x-2.md`。
 * **绝不覆盖**：经验是可复用的知识，覆盖等于丢历史。
 * @param readFile - 读文件，注入以便测试。
 * @param base - 形如 `2026-12-04T0930_slug`，不含扩展名。
 * @returns 可用的完整文件名。
 */
export async function availableFileName(
  readFile: (path: string) => Promise<string>,
  dir: string,
  base: string,
): Promise<string> {
  for (let attempt = 1; attempt < 100; attempt += 1) {
    const name = attempt === 1 ? `${base}.md` : `${base}-${attempt}.md`
    try {
      await readFile(`${dir}/${name}`)
      // 存在，继续试下一个
    } catch {
      return name
    }
  }
  throw new Error(`ops_record_lesson: 无法在 ${dir} 找到可用文件名（base=${base}）`)
}

/**
 * 注册 `ops_record_lesson`。
 * @param ctx - 插件上下文。
 * @param config - 已解析配置。
 */
export function applyLessonTool(ctx: Context, config: ResolvedConfig): void {
  ctx.systemPrompt.section({
    name: 'tool:ops_record_lesson',
    order: ctx.systemPrompt.getSectionOrder('TOOL_READ') + 25,
    text: ({ scope }) => ctx.tools.get('ops_record_lesson', scope) === undefined
      ? ''
      : 'After a patrol, record a lesson only when you observed something reusable that the next patrol would benefit from. It needs concrete evidence: a tool you called and the value you saw. Do not record guesses, and do not restate what module.md already says.',
    retirement: 'ops_record_lesson is no longer available.',
  })

  ctx.tools.register(defineTool({
    name: 'ops_record_lesson',
    description: 'Append one reusable lesson to a module knowledge base. Requires evidence. Never overwrites an existing lesson.',
    parameters: {
      scope: {
        type: 'string',
        required: true,
        description: `One of: ${KNOWN_SCOPES.join(', ')}`,
      },
      kind: {
        type: 'string',
        required: true,
        description: 'One of: diagnosis (how to tell this problem apart), baseline (what normal looks like), procedure (what to do next time).',
      },
      title: { type: 'string', required: true, description: 'One-line title. Becomes part of the file name.' },
      evidence: {
        type: 'string',
        required: true,
        description: 'Which tool or log, and the exact value observed. An empty guess is rejected.',
      },
      insight: { type: 'string', required: true, description: 'The reusable criterion or next step.' },
      source: { type: 'string', description: 'Optional: the tool or log file this came from.' },
      knownIssue: {
        type: 'string',
        description: 'Optional: also add this as a row in the module known-problems table.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', required: true },
          fileName: { type: 'string', required: true },
          scope: { type: 'string', required: true },
          cardUpdated: { type: 'boolean', required: true },
          knownIssueAdded: { type: 'boolean', required: true },
          cardNote: { type: 'string', description: 'Set when the lesson file was written but the module card could not be updated, with the reason.' },
          bytes: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: [
          `已写入 ${value.path}（${value.bytes} 字节）`,
          value.cardUpdated ? '已更新模块卡片的"近期经验"' : '模块卡片未更新',
          value.knownIssueAdded ? '已追加到"已知问题"表' : '',
          value.cardNote === undefined ? '' : `注意：${value.cardNote}`,
        ].filter((line) => line !== '').join('\n'),
      }],
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const scope = args.scope.trim()
      if (!(KNOWN_SCOPES as readonly string[]).includes(scope)) {
        throw new ToolArgsError([`scope must be one of: ${KNOWN_SCOPES.join(', ')}`])
      }
      const kind = args.kind.trim() as LessonKind
      if (!KINDS.includes(kind)) {
        throw new ToolArgsError([`kind must be one of: ${KINDS.join(', ')}`])
      }
      const title = args.title.trim().slice(0, MAX_TITLE)
      const evidence = args.evidence.trim()
      const insight = args.insight.trim()
      if (title.length === 0) throw new ToolArgsError(['title must be non-empty'])
      // 没有证据的经验不写：这是"不要把模型总结当权威"的机械保证。
      if (evidence.length < 8) {
        throw new ToolArgsError(['evidence must name the tool or log and the observed value; a guess is not evidence'])
      }
      if (insight.length < 8) {
        throw new ToolArgsError(['insight must state a reusable criterion, not a single word'])
      }

      exec.signal.throwIfAborted()
      const now = new Date()
      const baseDir = scope === 'global'
        ? `${config.workspaceRoot}/global`
        : `${config.workspaceRoot}/modules/${scope}`
      const lessonsDir = `${baseDir}/lessons`
      const cardPath = scope === 'global' ? `${config.workspaceRoot}/global/README.md` : `${baseDir}/module.md`

      const readText = async (path: string): Promise<string> => readFile(path, 'utf8')

      const stem = lessonFileName(now, title).replace(/\.md$/, '')
      const fileName = await availableFileName(readText, lessonsDir, stem)
      const path = `${lessonsDir}/${fileName}`
      const markdown = renderLesson({ scope, kind, title, evidence, insight, ...args.source === undefined ? {} : { source: args.source } }, now)

      await mkdir(lessonsDir, { recursive: true })
      await writeFile(path, markdown, { encoding: 'utf8', signal: exec.signal })

      // 更新卡片：只追加，找不到段落就跳过并在返回里说明。
      let cardUpdated = false
      let knownIssueAdded = false
      let cardNote: string | undefined
      let card = ''
      try {
        card = await readText(cardPath)
      } catch (error: unknown) {
        // 读不到卡片不是致命错误——经验文件已经写好了。
        cardNote = `读不到 ${cardPath}：${describe(error)}`
      }
      if (card !== '') {
        let next = appendLessonLink(card, fileName, title)
        if (next === null) {
          cardNote = '卡片里找不到"## 近期经验"段，未追加链接'
        }
        cardUpdated = next !== null
        if (next !== null && args.knownIssue !== undefined && args.knownIssue.trim() !== '') {
          const withIssue = appendKnownIssue(
            next,
            args.knownIssue.trim(),
            formatDay(now),
            `lessons/${fileName}`,
          )
          if (withIssue !== null) {
            next = withIssue
            knownIssueAdded = true
          }
        }
        if (next !== null) {
          // 写回失败必须报出来。**静默跳过会让"经验写进去了但卡片没更新"
          // 变成一个看不见的不一致**——这正是实测中踩到的坑。
          //
          // 用 node:fs 而不是 ctx.fs：`ctx.fs` 在 fs-sandbox 下受
          // `writableRoots(sandboxPolicy)` 约束，那是 session 的 working
          // directory（如 /root/ops-workspace），而经验库在 /var/dsh-ops 下，
          // 不在那个根里。`ops_report` 同样用 node:fs 写 /var/dsh-ops，
          // 两处保持一致，而不是一半走 sandbox 一半不走。
          try {
            await writeFile(cardPath, next, { encoding: 'utf8', signal: exec.signal })
          } catch (error: unknown) {
            cardUpdated = false
            cardNote = `经验文件已写入，但更新 ${cardPath} 失败：${describe(error)}`
          }
        }
      }

      return {
        path,
        fileName,
        scope,
        cardUpdated,
        knownIssueAdded,
        ...cardNote === undefined ? {} : { cardNote },
        bytes: Buffer.byteLength(markdown, 'utf8'),
      }
    },
  }))
}

/** 把错误压成一行，用于返回给模型。 */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** `YYYY-MM-DD`。 */
function formatDay(now: Date): string {
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${m}-${d}`
}
