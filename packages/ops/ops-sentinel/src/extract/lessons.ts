/**
 * 经验库的读写：模块基线与经验条目的结构、渲染、路径推导。
 *
 * 纯函数层：不碰文件系统，因此可以用字符串直接单测。真正的读写由
 * `src/tools/recall.ts` 与 `src/tools/lesson.ts` 完成。
 *
 * 设计见 `docs/workspace-layout.md` 与 `docs/plan-workspace-and-observability.md` 的 Phase B。
 */

/** 一条经验的分类。 */
export type LessonKind = 'diagnosis' | 'baseline' | 'procedure'

/** 一条待写入的经验。 */
export interface Lesson {
  /** 模块名（`nginx` / `redis` / `agent` / `system`）或 `global`。 */
  scope: string
  /** 分类。 */
  kind: LessonKind
  /** 一句话标题，会成为文件名的一部分。 */
  title: string
  /** 证据：哪次巡检、看到了什么具体值。**必填**，否则不写。 */
  evidence: string
  /** 可复用的判据或处置方式。 */
  insight: string
  /** 相关的工具或日志来源。 */
  source?: string
}

/** 从 `module.md` 里解析出来的结构。 */
export interface ModuleCard {
  /** 模块标题（`# 模块：xxx` 里的部分）。 */
  title: string | null
  /** 基线行，形如 `| 指标 | 范围 | 日期 | 证据 |`。 */
  baseline: string[]
  /** 已知问题行。 */
  knownIssues: string[]
  /** 近期经验列表（指向 lessons/ 的路径）。 */
  recentLessons: string[]
}

/** 经验库的根，相对 `reportDir` 的上一级。 */
export const WORKSPACE_DIR = 'workspace'

/**
 * 把一个标题转成经验文件名可用的 slug。
 *
 * 只保留小写字母、数字与连字符；中文会被转成空，因此调用方应在 slug 为空时
 * 退回一个稳定的后备名。
 * @param title - 经验标题。
 * @returns 仅含 `[a-z0-9-]` 的 slug，最长 40 字符；无法产生时返回空串。
 */
export function lessonSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
}

/**
 * 生成经验文件名。
 *
 * 格式 `YYYY-MM-DDTHHmm_{slug}.md`。slug 为空（例如纯中文标题）时用
 * `lesson-<hash>` 兜底，保证文件名合法且稳定。
 * @param now - 写入时刻。
 * @param title - 经验标题。
 * @returns 文件名（不含目录）。
 */
export function lessonFileName(now: Date, title: string): string {
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${
    pad(now.getHours())}${pad(now.getMinutes())}`
  const slug = lessonSlug(title)
  if (slug.length > 0) return `${stamp}_${slug}.md`
  // 中文标题没有 ASCII slug：用短哈希保证唯一且可读。
  return `${stamp}_lesson-${shortHash(title)}.md`
}

/** 补零到两位。 */
function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** 稳定短哈希：同一标题总得到同一个后缀，避免重复写入产生多份文件。 */
export function shortHash(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0').slice(0, 8)
}

/**
 * 渲染一条经验的 markdown。
 * @param lesson - 经验内容。
 * @param now - 写入时刻。
 * @returns 完整的 markdown 文本。
 */
export function renderLesson(lesson: Lesson, now: Date): string {
  return [
    `# ${lesson.title}`,
    '',
    `- 模块：${lesson.scope}`,
    `- 分类：${lesson.kind}`,
    `- 记录时间：${now.toISOString()}`,
    ...lesson.source === undefined ? [] : [`- 来源：${lesson.source}`],
    '',
    '## 证据',
    '',
    lesson.evidence,
    '',
    '## 判据',
    '',
    lesson.insight,
    '',
    '---',
    '',
    '> 本条目由巡检 agent 生成，**不是权威结论**。证据链不足时以人工判断为准。',
    '> 若要修改判据，请直接编辑本文件；`ops_record_lesson` 不会覆盖已有文件。',
    '',
  ].join('\n')
}

/**
 * 解析模块卡片的表格行。
 * @param markdown - `module.md` 全文。
 * @returns 拆分出的各段行。
 */
export function parseModuleCard(markdown: string): ModuleCard {
  const titleMatch = /^#\s*模块[：:]\s*(.+)$/m.exec(markdown)
  const section = (heading: string): string[] => {
    // JS 没有 \Z；段尾用「下一个 ## 标题或文末」表达。
    const re = new RegExp(`^## ${heading}\\s*$([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, 'm')
    const m = re.exec(markdown)
    if (m === null) return []
    const rows = (m[1] ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('|'))

    // 表格的第一行是表头，第二行是 `| --- |` 分隔；两者都不是数据。
    const dataStart = rows.findIndex((line) => /^\|\s*-+/.test(line))
    const dataRows = dataStart < 0 ? [] : rows.slice(dataStart + 1)
    return dataRows.filter((line) => !/待填|暂无/.test(line))
  }
  return {
    title: titleMatch === null ? null : titleMatch[1]!.trim(),
    baseline: section('基线'),
    knownIssues: section('已知问题'),
    recentLessons: (() => {
      const m = /^## 近期经验[\s\S]*?(?=^## |$(?![\s\S]))/m.exec(markdown)
      if (m === null) return []
      return (m[0].match(/[^\s/()]+\.md/g) ?? [])
    })(),
  }
}

/**
 * 把一条经验追加到模块卡片的"近期经验"段。
 *
 * **只在"近期经验"段追加一行**，不动基线、已知问题与其它段——这是
 * "经验只追加不改写"的机械保证。
 * @param markdown - 原 `module.md` 全文。
 * @param fileName - 新经验文件名。
 * @param title - 经验标题。
 * @returns 追加后的全文；找不到"近期经验"段时返回 null，调用方应报错而不是瞎写。
 */
export function appendLessonLink(markdown: string, fileName: string, title: string): string | null {
  const headingRe = /^## 近期经验[^\n]*\n/m
  const heading = headingRe.exec(markdown)
  if (heading === null) return null

  const afterHeading = heading.index + heading[0].length
  const rest = markdown.slice(afterHeading)
  const nextHeading = /^## /m.exec(rest)
  const sectionEnd = nextHeading === null ? markdown.length : afterHeading + nextHeading.index

  const sectionBody = markdown.slice(afterHeading, sectionEnd)
  const entry = `- [${title}](lessons/${fileName})`
  // 已有内容时插在段落末尾；段里只有占位文字时替换掉它。
  const cleaned = sectionBody.replace(/（暂无）\s*\n?/, '')
  const insertion = cleaned.trim().length === 0
    ? `${entry}\n`
    : `${cleaned.trimEnd()}\n${entry}\n`

  return `${markdown.slice(0, afterHeading)}\n${insertion}\n${markdown.slice(sectionEnd)}`
}

/**
 * 把一条经验行追加到"已知问题"表。
 *
 * @param markdown - 原 `module.md` 全文。
 * @param problem - 问题描述（会成为表格第一列）。
 * @param firstSeen - 首次发现时间，形如 `2026-12-04`。
 * @param reference - 指向 lessons 的相对路径。
 * @returns 追加后的全文；找不到表格时返回 null。
 */
export function appendKnownIssue(
  markdown: string,
  problem: string,
  firstSeen: string,
  reference: string,
): string | null {
  const marker = '## 已知问题'
  const idx = markdown.indexOf(marker)
  if (idx < 0) return null
  const rest = markdown.slice(idx)
  // 在"已知问题"段里找最后一条表格数据行
  const lines = rest.split('\n')
  let lastTable = -1
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!.trim()
    if (line.startsWith('## ') && i > 0) break
    if (line.startsWith('|') && !/^\|\s*-+/.test(line) && !/问题 \|/.test(line)) lastTable = i
  }
  if (lastTable < 0) return null
  const row = `| ${escapeCell(problem)} | ${firstSeen} | 待处理 | [${reference.split('/').pop()}](${reference}) |`
  lines.splice(lastTable + 1, 0, row)
  return `${markdown.slice(0, idx)}${lines.join('\n')}`
}

/** 表格单元格里的 `|` 会串列，换成全角。 */
function escapeCell(text: string): string {
  return text.replace(/\|/g, '｜').replace(/\n/g, ' ')
}
