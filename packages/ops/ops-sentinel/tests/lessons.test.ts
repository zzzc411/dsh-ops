import { describe, expect, it } from 'vitest'
import {
  appendKnownIssue,
  appendLessonLink,
  lessonFileName,
  lessonSlug,
  parseModuleCard,
  renderLesson,
  shortHash,
} from '../src/extract/lessons.ts'

const NOW = new Date('2026-12-04T09:30:00')

/** 一份与 init-workspace.sh 生成的模块卡片同构的样本。 */
const MODULE_MD = `# 模块：nginx

## 监控对象

配置与连接数。

## 基线

| 指标 | 正常范围 | 确认日期 | 证据 |
| --- | --- | --- | --- |
| 5xx 比例 | < 0.1% | 2026-12-04 | 首轮巡检 |

## 已知问题

| 问题 | 首次发现 | 状态 | 参考 |
| --- | --- | --- | --- |
| stub_status 未开启 | 2026-12-04 | 待处理 | lessons/2026-12-04T0940_stub.md |

## 近期经验

- [stub_status 未开启就没有连接数](lessons/2026-12-04T0940_stub.md)
`

describe('lessonSlug', () => {
  it('把英文标题转成连字符 slug', () => {
    expect(lessonSlug('Upstream Timeout Spike')).toBe('upstream-timeout-spike')
  })

  it('去掉首尾连字符与多余符号', () => {
    expect(lessonSlug('  --hello---world--  ')).toBe('hello-world')
  })

  it('纯中文标题得到空串', () => {
    expect(lessonSlug('磁盘快满了')).toBe('')
  })

  it('限制长度', () => {
    expect(lessonSlug('a'.repeat(100)).length).toBeLessThanOrEqual(40)
  })
})

describe('shortHash', () => {
  it('同一输入稳定', () => {
    expect(shortHash('磁盘快满了')).toBe(shortHash('磁盘快满了'))
  })

  it('不同输入不同', () => {
    expect(shortHash('a')).not.toBe(shortHash('b'))
  })

  it('是 8 位十六进制', () => {
    expect(shortHash('x')).toMatch(/^[0-9a-f]{8}$/)
  })
})

describe('lessonFileName', () => {
  it('时间戳在前，用 T 分隔', () => {
    const name = lessonFileName(NOW, 'redis miss rate')
    expect(name).toBe('2026-12-04T0930_redis-miss-rate.md')
  })

  it('中文标题用哈希兜底', () => {
    const name = lessonFileName(NOW, '磁盘快满了')
    expect(name).toMatch(/^2026-12-04T0930_lesson-[0-9a-f]{8}\.md$/)
  })

  it('同一分钟的同一标题得到同名文件（防重复）', () => {
    expect(lessonFileName(NOW, '磁盘快满了')).toBe(lessonFileName(NOW, '磁盘快满了'))
  })

  it('文件名不含空格与路径分隔符', () => {
    const name = lessonFileName(NOW, 'a/b c')
    expect(name).not.toContain(' ')
    expect(name.split('/')).toHaveLength(1)
  })
})

describe('renderLesson', () => {
  const lesson = {
    scope: 'nginx',
    kind: 'diagnosis' as const,
    title: 'upstream 超时集中出现',
    evidence: 'ops_read_log raw 第 32-43 行：每分钟一条 upstream timed out',
    insight: '出现该模式先查后端 8080 是否存活，再查 nginx upstream 配置。',
    source: 'ops_read_log',
  }

  it('包含标题、模块、分类与证据', () => {
    const md = renderLesson(lesson, NOW)
    expect(md).toContain('# upstream 超时集中出现')
    expect(md).toContain('模块：nginx')
    expect(md).toContain('分类：diagnosis')
    expect(md).toContain('## 证据')
    expect(md).toContain('upstream timed out')
  })

  it('标注不是权威结论', () => {
    expect(renderLesson(lesson, NOW)).toContain('不是权威结论')
  })

  it('没有 source 时不出现来源行', () => {
    const { source: _drop, ...withoutSource } = lesson
    expect(renderLesson(withoutSource, NOW)).not.toContain('来源：')
  })
})

describe('parseModuleCard', () => {
  const card = parseModuleCard(MODULE_MD)

  it('读出模块标题', () => {
    expect(card.title).toBe('nginx')
  })

  it('读出基线与已知问题行', () => {
    expect(card.baseline).toHaveLength(1)
    expect(card.baseline[0]).toContain('5xx 比例')
    expect(card.knownIssues).toHaveLength(1)
    expect(card.knownIssues[0]).toContain('stub_status')
  })

  it('读出近期经验的文件名', () => {
    expect(card.recentLessons).toContain('2026-12-04T0940_stub.md')
  })

  it('过滤掉占位行与分隔行', () => {
    const placeholder = [
      '# 模块：x',
      '## 基线',
      '| 指标 | 正常范围 |',
      '| --- | --- |',
      '| （待填） | — |',
    ].join('\n')
    expect(parseModuleCard(placeholder).baseline).toHaveLength(0)
  })

  it('没有标题时不崩', () => {
    expect(parseModuleCard('# 别的').title).toBeNull()
  })
})

describe('appendLessonLink', () => {
  it('在近期经验段追加一行', () => {
    const result = appendLessonLink(MODULE_MD, '2026-12-05T0100_new.md', '新经验')
    expect(result).not.toBeNull()
    expect(result).toContain('- [新经验](lessons/2026-12-05T0100_new.md)')
    // 原有条目仍在
    expect(result).toContain('stub_status 未开启就没有连接数')
  })

  it('不动基线与其他段', () => {
    const result = appendLessonLink(MODULE_MD, 'x.md', 't')!
    expect(result).toContain('| 5xx 比例 | < 0.1% | 2026-12-04 | 首轮巡检 |')
    expect(result).toContain('## 已知问题')
  })

  it('段里只有占位文字时替换掉', () => {
    const withPlaceholder = MODULE_MD.replace(
      /\n- \[stub_status[^\n]*\n/,
      '\n（暂无）\n',
    )
    const result = appendLessonLink(withPlaceholder, 'y.md', '第一条')!
    expect(result).not.toContain('（暂无）')
    expect(result).toContain('- [第一条](lessons/y.md)')
  })

  it('找不到近期经验段时返回 null，不瞎写', () => {
    expect(appendLessonLink('# 模块：x\n\n## 基线\n', 'a.md', 't')).toBeNull()
  })
})

describe('appendKnownIssue', () => {
  it('插到已知问题表的最后一行之后', () => {
    const result = appendKnownIssue(MODULE_MD, '内存碎片率偏高', '2026-12-05', 'lessons/2026-12-05T0100_x.md')
    expect(result).not.toBeNull()
    const lines = result!.split('\n')
    const index = lines.findIndex((l) => l.includes('内存碎片率偏高'))
    const previousIssue = lines.findIndex((l) => l.includes('stub_status 未开启'))
    expect(index).toBeGreaterThan(previousIssue)
  })

  it('问题描述里的竖线被换成全角，不串列', () => {
    const result = appendKnownIssue(MODULE_MD, 'a | b', '2026-12-05', 'lessons/x.md')!
    expect(result).toContain('a ｜ b')
  })

  it('找不到表格时返回 null', () => {
    expect(appendKnownIssue('# 模块：x\n', 'p', 'd', 'r')).toBeNull()
  })

  it('不改动基线表', () => {
    const result = appendKnownIssue(MODULE_MD, 'p', '2026-12-05', 'lessons/x.md')!
    expect(result).toContain('| 5xx 比例 | < 0.1% | 2026-12-04 | 首轮巡检 |')
  })
})
