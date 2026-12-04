import { describe, expect, it } from 'vitest'
import { checkOpsRecordLesson, DEFAULT_LESSON_SCOPES, LESSON_TOOL } from '../src/policy/guard.ts'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'

/** 造一条只填 guard 会读的字段的调用。 */
function execOf(name: string, args: unknown): Readonly<ToolExecution> {
  return { name, arguments: args, callId: 'call-guard' } as unknown as Readonly<ToolExecution>
}

describe('checkOpsRecordLesson 的 scope 白名单', () => {
  it('允许清单内的模块通过', () => {
    for (const scope of DEFAULT_LESSON_SCOPES) {
      expect(checkOpsRecordLesson(execOf(LESSON_TOOL, { scope }), DEFAULT_LESSON_SCOPES)).toBeUndefined()
    }
  })

  // 路径由 scope 拼出来：{workspaceRoot}/modules/<scope>/lessons/...
  // 所以 scope 里的 `../` 能写到 workspace 外，必须在 guard 挡住。
  it('拒绝含路径分隔符的 scope', () => {
    for (const scope of ['../../etc', 'a/b', 'a\\b', '..', '/etc']) {
      const denial = checkOpsRecordLesson(execOf(LESSON_TOOL, { scope }), DEFAULT_LESSON_SCOPES)
      expect(denial, scope).toBeDefined()
    }
  })

  it('拒绝不在清单里的模块名', () => {
    const denial = checkOpsRecordLesson(execOf(LESSON_TOOL, { scope: 'mysql' }), DEFAULT_LESSON_SCOPES)
    expect(denial).toBeDefined()
    expect(denial?.reason).toContain('not in the allowed list')
  })

  it('拒绝缺失或非字符串的 scope', () => {
    expect(checkOpsRecordLesson(execOf(LESSON_TOOL, {}), DEFAULT_LESSON_SCOPES)).toBeDefined()
    expect(checkOpsRecordLesson(execOf(LESSON_TOOL, { scope: 42 }), DEFAULT_LESSON_SCOPES)).toBeDefined()
    expect(checkOpsRecordLesson(execOf(LESSON_TOOL, { scope: '' }), DEFAULT_LESSON_SCOPES)).toBeDefined()
    expect(checkOpsRecordLesson(execOf(LESSON_TOOL, null), DEFAULT_LESSON_SCOPES)).toBeDefined()
  })

  it('空允许清单等于禁止写任何经验', () => {
    expect(checkOpsRecordLesson(execOf(LESSON_TOOL, { scope: 'nginx' }), [])).toBeDefined()
  })

  it('拒绝原因里带稳定错误码', () => {
    const denial = checkOpsRecordLesson(execOf(LESSON_TOOL, { scope: 'nope' }), DEFAULT_LESSON_SCOPES)
    expect(denial?.info?.code).toBe('SCOPE_NOT_ALLOWED')
  })

  it('大小写不同视为不同模块（Linux 严格）', () => {
    expect(checkOpsRecordLesson(execOf(LESSON_TOOL, { scope: 'Nginx' }), DEFAULT_LESSON_SCOPES)).toBeDefined()
  })
})

describe('DEFAULT_LESSON_SCOPES', () => {
  it('与 modules.yml 的四个模块加 global 对齐', () => {
    expect([...DEFAULT_LESSON_SCOPES].sort()).toEqual(['agent', 'global', 'nginx', 'redis', 'system'])
  })

  it('被冻结，运行时不可改', () => {
    expect(Object.isFrozen(DEFAULT_LESSON_SCOPES)).toBe(true)
  })
})
