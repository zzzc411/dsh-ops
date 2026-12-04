import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readTail, traceFilesInWindow } from '../src/tools/traces.ts'

describe('readTail', () => {
  it('文件小于上限时全量读入', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops-tail-'))
    const file = join(dir, 'a.log')
    writeFileSync(file, 'line1\nline2\n', 'utf8')
    try {
      const result = await readTail(file, 1024)
      expect(result.truncated).toBe(false)
      expect(result.text).toBe('line1\nline2\n')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('超过上限时只读尾部，并丢掉半行', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops-tail-'))
    const file = join(dir, 'b.log')
    // 每行 10 字节，共 50 行；上限 100 字节只够尾部约 10 行
    const lines = Array.from({ length: 50 }, (_, i) => `line${String(i).padStart(4, '0')}x`)
    writeFileSync(file, `${lines.join('\n')}\n`, 'utf8')
    try {
      const result = await readTail(file, 100)
      expect(result.truncated).toBe(true)
      // 第一个字符不应是半行：读到的文本应以完整的 line 开头
      expect(result.text.startsWith('line')).toBe(true)
      // 且必须包含最后一行
      expect(result.text.trimEnd().endsWith('line0049x')).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('文件不存在时抛错', async () => {
    await expect(readTail('/nonexistent/path/x.log', 1024)).rejects.toThrow()
  })
})

describe('traceFilesInWindow', () => {
  it('目录不存在时返回空', async () => {
    expect(await traceFilesInWindow('/nonexistent/dir', { from: 0, to: 1000 })).toEqual([])
  })

  it('只返回窗口覆盖的日期文件', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops-trfiles-'))
    for (const day of ['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05']) {
      writeFileSync(join(dir, `${day}.jsonl`), '', 'utf8')
    }
    try {
      // 窗口只覆盖 12-04，但为了时区安全会多取前后一天
      const from = Date.parse('2026-12-04T00:00:00Z')
      const to = Date.parse('2026-12-04T23:59:59Z')
      const files = await traceFilesInWindow(dir, { from, to })
      const names = files.map((f) => f.slice(dir.length + 1))
      expect(names).toContain('2026-12-04.jsonl')
      // 不该包含两天前与两天后的
      expect(names).not.toContain('2026-12-02.jsonl')
      expect(names).not.toContain('2026-12-05.jsonl')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('跳过不存在的日期文件', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops-trfiles2-'))
    mkdirSync(join(dir, 'sub'), { recursive: true })
    try {
      const files = await traceFilesInWindow(dir, {
        from: Date.parse('2026-12-04T00:00:00Z'),
        to: Date.parse('2026-12-04T23:00:00Z'),
      })
      expect(files).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
