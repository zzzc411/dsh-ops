import { describe, expect, it } from 'vitest'
import { validateModules } from '../src/tools/save-config.ts'

describe('validateModules', () => {
  it('接受完整配置', () => {
    const result = validateModules([{
      id: 'nginx',
      enabled: true,
      tools: ['ops_inspect_nginx'],
      allowShell: false,
      schedule: { enabled: true, cron: '0 2 * * *' },
      prompt: '看 upstream',
    }])
    expect(result).toHaveLength(1)
    expect(result[0]!.id).toBe('nginx')
    expect(result[0]!.schedule.cron).toBe('0 2 * * *')
  })

  it('省略的字段填默认值', () => {
    const result = validateModules([{ id: 'redis' }])
    expect(result[0]).toEqual({
      id: 'redis',
      enabled: true,
      tools: [],
      allowShell: false,
      schedule: { enabled: false, cron: '0 2 * * *' },
      prompt: '',
    })
  })

  it('拒绝未知模块名', () => {
    expect(() => validateModules([{ id: 'mysql' }])).toThrow(/must be one of/)
  })

  it('拒绝空 id', () => {
    expect(() => validateModules([{ id: '  ' }])).toThrow(/non-empty/)
  })

  it('拒绝重复 id', () => {
    expect(() => validateModules([{ id: 'nginx' }, { id: 'nginx' }])).toThrow(/duplicates/)
  })

  it('拒绝六段 cron', () => {
    expect(() => validateModules([{ id: 'nginx', schedule: { cron: '0 0 2 * * *' } }]))
      .toThrow(/需要 5 段/)
  })

  it('拒绝含非法字符的 cron', () => {
    expect(() => validateModules([{ id: 'nginx', schedule: { cron: '0 2 * * SUN' } }]))
      .toThrow(/非法字符/)
  })

  it('接受 path 分隔符的模块名会被拒绝', () => {
    expect(() => validateModules([{ id: '../../etc' }])).toThrow(/must be one of/)
  })

  it('空数组合法', () => {
    expect(validateModules([])).toEqual([])
  })

  it('保留工具列表顺序与内容', () => {
    const result = validateModules([{ id: 'agent', tools: ['b', 'a'] }])
    expect(result[0]!.tools).toEqual(['b', 'a'])
  })
})
