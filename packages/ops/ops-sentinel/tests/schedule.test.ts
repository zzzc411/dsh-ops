import { describe, expect, it } from 'vitest'
import { checkCronShape, patrolPrompt, TITLE_PREFIX, taskTitle } from '../src/tools/schedule.ts'

describe('taskTitle', () => {
  it('用固定前缀加模块名', () => {
    expect(taskTitle('nginx')).toBe('patrol:nginx')
  })

  it('前缀可用于筛选', () => {
    expect(taskTitle('redis').startsWith(TITLE_PREFIX)).toBe(true)
  })

  it('不同模块互不相同', () => {
    expect(taskTitle('nginx')).not.toBe(taskTitle('redis'))
  })
})

describe('checkCronShape', () => {
  it('接受标准五段式', () => {
    expect(checkCronShape('0 2 * * *')).toBeNull()
    expect(checkCronShape('*/15 * * * *')).toBeNull()
    expect(checkCronShape('0 0 1 1 0')).toBeNull()
  })

  it('拒绝六段（带秒）', () => {
    const error = checkCronShape('0 0 2 * * *')
    expect(error).toContain('需要 5 段')
    expect(error).toContain('6 段')
  })

  it('拒绝段数不足', () => {
    expect(checkCronShape('0 2 *')).toContain('需要 5 段')
  })

  it('拒绝非法字符', () => {
    expect(checkCronShape('0 2 * * SUN')).toContain('非法字符')
    // 不含空格的注入串：走字符检查而不是段数检查
    expect(checkCronShape('0 2 * * 1;rm')).toContain('非法字符')
    expect(checkCronShape('0 2 * * $(id)')).toContain('非法字符')
  })

  it('含空格的注入串先被段数检查拦下', () => {
    // 两个检查都成立，先命中的是段数
    expect(checkCronShape('0 2 * * 1; rm -rf /')).toContain('需要 5 段')
  })

  it('容忍多余空格', () => {
    expect(checkCronShape('  0   2  *  *  *  ')).toBeNull()
  })
})

describe('patrolPrompt', () => {
  it('单模块点名 scope 与工具', () => {
    const prompt = patrolPrompt('nginx')
    expect(prompt).toContain('只巡检 nginx')
    expect(prompt).toContain('ops_recall')
    expect(prompt).toContain('ops_report')
  })

  it('global scope 用不同措辞', () => {
    expect(patrolPrompt('global')).toContain('全局巡检')
  })

  it('带关注点时追加', () => {
    const prompt = patrolPrompt('redis', '重点看命中率')
    expect(prompt).toContain('关注点：重点看命中率')
  })

  it('关注点为空时不追加空段', () => {
    expect(patrolPrompt('redis', '   ')).not.toContain('关注点')
  })

  it('不写具体阈值（阈值属于 module.md 的基线）', () => {
    const prompt = patrolPrompt('nginx')
    expect(prompt).not.toMatch(/\d+%/)
  })

  it('要求先 recall 再取证再报告', () => {
    const prompt = patrolPrompt('nginx')
    const recallAt = prompt.indexOf('ops_recall')
    const reportAt = prompt.indexOf('ops_report')
    expect(recallAt).toBeGreaterThan(-1)
    expect(reportAt).toBeGreaterThan(recallAt)
  })
})
