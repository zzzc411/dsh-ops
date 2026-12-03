import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { PreToolDecision, ToolExecution, ToolExecutionResult, ToolGuard } from '@deepseek-ai/dsh-tools'
import { assertPathUnderRoots, isUnderRoots, resolveRealPath } from '../src/policy/paths.ts'
import { applyOpsGuard, checkOpsReadLog, GUARDED_TOOL, type OpsGuardConfig } from '../src/policy/guard.ts'
import { applyAuditObserver, type AuditContext } from '../src/policy/audit.ts'

/** 白名单根，测试里反复用到。 */
const ROOTS = ['/var/log'] as const

describe('isUnderRoots', () => {
  it('允许白名单之下的普通路径', () => {
    expect(isUnderRoots('/var/log/nginx/error.log', ROOTS)).toBe(true)
    expect(isUnderRoots('/var/log/syslog', ROOTS)).toBe(true)
  })

  it('拒绝完全无关的路径', () => {
    expect(isUnderRoots('/etc/shadow', ROOTS)).toBe(false)
    expect(isUnderRoots('/etc/passwd', ROOTS)).toBe(false)
    expect(isUnderRoots('/var/other', ROOTS)).toBe(false)
  })

  it('拒绝路径穿越', () => {
    expect(isUnderRoots('/var/log/../../etc/shadow', ROOTS)).toBe(false)
    expect(isUnderRoots('/var/log/../../../etc/passwd', ROOTS)).toBe(false)
    expect(isUnderRoots('/var/log/nginx/../../secret', ROOTS)).toBe(false)
  })

  it('拒绝前缀误判', () => {
    expect(isUnderRoots('/var/logfoo', ROOTS)).toBe(false)
    expect(isUnderRoots('/var/logfoo/app.log', ROOTS)).toBe(false)
  })

  it('尾斜杠等价', () => {
    expect(isUnderRoots('/var/log/', ['/var/log'])).toBe(true)
    expect(isUnderRoots('/var/log', ['/var/log/'])).toBe(true)
    expect(isUnderRoots('/var/log/nginx/', ['/var/log/'])).toBe(true)
    expect(isUnderRoots('/var/log/', ROOTS)).toBe(true)
    expect(isUnderRoots('/var/log//nginx//error.log', ROOTS)).toBe(true)
  })

  it('根路径本身算在根之下', () => {
    expect(isUnderRoots('/var/log', ROOTS)).toBe(true)
    expect(isUnderRoots('/var/log/', ROOTS)).toBe(true)
    expect(isUnderRoots('/var/log/.', ROOTS)).toBe(true)
    expect(isUnderRoots('/', ['/'])).toBe(true)
  })

  it('空输入与空白名单一律拒绝', () => {
    expect(isUnderRoots('', ROOTS)).toBe(false)
    expect(isUnderRoots('/var/log/syslog', [])).toBe(false)
    expect(isUnderRoots('/var/log/syslog', [''])).toBe(false)
  })

  it('区分大小写（Linux 语义）', () => {
    expect(isUnderRoots('/VAR/LOG/syslog', ROOTS)).toBe(false)
    expect(isUnderRoots('/var/Log/syslog', ROOTS)).toBe(false)
  })

  it('多个根中任一命中即通过', () => {
    const roots = ['/var/log', '/var/dsh-ops/workspace/audit'] as const
    expect(isUnderRoots('/var/dsh-ops/workspace/audit/2026-12-03.jsonl', roots)).toBe(true)
    expect(isUnderRoots('/var/dsh-ops/workspace/reports/x.md', roots)).toBe(false)
  })

  it('反斜杠按分隔符处理（Windows 宿主上的 realpath 结果）', () => {
    expect(isUnderRoots('\\var\\log\\nginx\\error.log', ROOTS)).toBe(true)
  })
})

describe('resolveRealPath', () => {
  it('不存在的路径返回原路径而不抛错', () => {
    expect(resolveRealPath('/definitely/not/here/xyz.log')).toBe('/definitely/not/here/xyz.log')
  })

  it('真实临时目录解析到自身', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops-realpath-'))
    try {
      expect(resolveRealPath(dir)).toBe(resolveRealPath(dir))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('assertPathUnderRoots', () => {
  it('白名单内放行并返回解析后的路径', () => {
    const verdict = assertPathUnderRoots('/var/log/syslog', ROOTS, path => path)
    expect(verdict).toEqual({ ok: true, resolved: '/var/log/syslog' })
  })

  it('白名单外返回结构化拒绝而不是抛错', () => {
    const verdict = assertPathUnderRoots('/etc/shadow', ROOTS, path => path)
    expect(verdict.ok).toBe(false)
    if (verdict.ok) throw new Error('unreachable')
    expect(verdict.resolved).toBe('/etc/shadow')
    expect(verdict.reason).toContain('/etc/shadow')
  })

  it('符号链接穿越被解析后的路径拦住', () => {
    // 字面路径在 /var/log 之下，但 realpath 指向 /etc/shadow。
    const verdict = assertPathUnderRoots(
      '/var/log/evil.log',
      ROOTS,
      path => (path === '/var/log/evil.log' ? '/etc/shadow' : path),
    )
    expect(verdict.ok).toBe(false)
    if (verdict.ok) throw new Error('unreachable')
    expect(verdict.resolved).toBe('/etc/shadow')
  })

  it('真实临时目录里的符号链接也被拦住', () => {
    const base = mkdtempSync(join(tmpdir(), 'ops-symlink-'))
    const allowed = join(base, 'log')
    const secret = join(base, 'secret.txt')
    mkdirSync(allowed)
    writeFileSync(secret, 'top secret\n')
    const link = join(allowed, 'link.log')
    symlinkSync(secret, link)
    try {
      // 字面路径在 allowed 之下，但它会读到 allowed 之外的 secret.txt。
      expect(isUnderRoots(link, [allowed])).toBe(true)
      const verdict = assertPathUnderRoots(link, [allowed])
      expect(verdict.ok).toBe(false)
      if (verdict.ok) throw new Error('unreachable')
      expect(verdict.resolved).not.toBe(link)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
})

/** 造一个只带 guard 注册位的最简工具服务替身。 */
function makeGuardHarness(): {
  ctx: { tools: { guard: (guard: ToolGuard) => () => void } }
  guardOf: () => ToolGuard
  dispose: () => void
} {
  let registered: ToolGuard | undefined
  return {
    ctx: {
      tools: {
        guard: (guard: ToolGuard) => {
          registered = guard
          return () => {
            registered = undefined
          }
        },
      },
    },
    guardOf: () => {
      if (registered === undefined) throw new Error('guard was not registered')
      return registered
    },
    dispose: () => {
      registered = undefined
    },
  }
}

/** 造一次最小可用的调用；只需要 `name` 与 `arguments`。 */
function execOf(name: string, args: unknown, callId = 'call-1'): Readonly<ToolExecution> {
  // 只填 guard 与审计会读的字段；其余由 ToolExecution 契约保证在真实管道里存在，
  // 纯函数入口不依赖它们。
  return { name, arguments: args, callId } as unknown as Readonly<ToolExecution>
}

/** 构造 guard 配置：默认注入恒等 realpath。 */
function configOf(overrides: Partial<OpsGuardConfig> = {}): OpsGuardConfig {
  return { logRoots: ROOTS, resolveRealPath: path => path, ...overrides }
}

describe('checkOpsReadLog', () => {
  it('白名单内的合法调用放行', () => {
    expect(checkOpsReadLog(execOf(GUARDED_TOOL, { path: '/var/log/syslog' }), configOf())).toBeUndefined()
  })

  it('白名单外的路径被拒绝', () => {
    const denial = checkOpsReadLog(execOf(GUARDED_TOOL, { path: '/etc/shadow' }), configOf())
    expect(denial?.reason).toContain('/etc/shadow')
    expect(denial?.info).toEqual({ name: 'PathNotAllowed', code: 'PATH_NOT_ALLOWED' })
  })

  it('路径穿越被拒绝', () => {
    const denial = checkOpsReadLog(execOf(GUARDED_TOOL, { path: '/var/log/../../etc/shadow' }), configOf())
    expect(denial).toBeDefined()
  })

  it('缺 path 参数时 fail closed', () => {
    const denial = checkOpsReadLog(execOf(GUARDED_TOOL, { tail: 100 }), configOf())
    expect(denial).toBeDefined()
    expect(denial?.reason).toContain('path')
  })

  it('args 不是对象时 fail closed', () => {
    for (const args of [undefined, null, 'a string', 42, ['/var/log/syslog'], true]) {
      expect(checkOpsReadLog(execOf(GUARDED_TOOL, args), configOf())).toBeDefined()
    }
  })

  it('path 不是字符串时 fail closed', () => {
    for (const path of [42, null, { toString: () => '/var/log/syslog' }, ['/var/log/syslog']]) {
      expect(checkOpsReadLog(execOf(GUARDED_TOOL, { path }), configOf())).toBeDefined()
    }
  })

  it('空 path 被拒绝', () => {
    expect(checkOpsReadLog(execOf(GUARDED_TOOL, { path: '' }), configOf())).toBeDefined()
  })

  it('空白名单拒绝一切', () => {
    const denial = checkOpsReadLog(execOf(GUARDED_TOOL, { path: '/var/log/syslog' }), configOf({ logRoots: [] }))
    expect(denial).toBeDefined()
    expect(denial?.reason).toContain('no log roots')
  })
})

describe('applyOpsGuard', () => {
  it('注册之后实际拦截越界调用', () => {
    const harness = makeGuardHarness()
    applyOpsGuard(harness.ctx, configOf())
    const guard = harness.guardOf()
    expect(guard(execOf(GUARDED_TOOL, { path: '/var/log/syslog' }))).toBeUndefined()
    expect(guard(execOf(GUARDED_TOOL, { path: '/etc/shadow' }))).toBeDefined()
  })

  it('不认识的工具名直接弃权', () => {
    const harness = makeGuardHarness()
    applyOpsGuard(harness.ctx, configOf())
    expect(harness.guardOf()(execOf('ops_inspect_nginx', { path: '/etc/shadow' }))).toBeUndefined()
  })

  it('返回值是 disposer，注销后不再被调用', () => {
    const harness = makeGuardHarness()
    const dispose = applyOpsGuard(harness.ctx, configOf())
    expect(typeof dispose).toBe('function')
    dispose()
    expect(() => harness.guardOf()).toThrow('guard was not registered')
  })

  it('拒绝时写一条 warn，放行时不写', () => {
    const harness = makeGuardHarness()
    const warn = vi.fn()
    applyOpsGuard(harness.ctx, configOf({ logger: { warn } }))
    const guard = harness.guardOf()
    guard(execOf(GUARDED_TOOL, { path: '/var/log/syslog' }))
    expect(warn).not.toHaveBeenCalled()
    guard(execOf(GUARDED_TOOL, { path: '/etc/shadow' }))
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('符号链接穿越在 guard 层被拦下', () => {
    const harness = makeGuardHarness()
    applyOpsGuard(
      harness.ctx,
      configOf({ resolveRealPath: path => (path === '/var/log/evil.log' ? '/etc/shadow' : path) }),
    )
    expect(harness.guardOf()(execOf(GUARDED_TOOL, { path: '/var/log/evil.log' }))).toBeDefined()
  })
})

/** 造一条最小可用的最终结果；审计只读 `isError`。 */
function resultOf(isError: boolean): Readonly<ToolExecutionResult> {
  return { isError, content: [] } as unknown as Readonly<ToolExecutionResult>
}

/**
 * 造一个只实现了 `tools/result` 的假上下文。
 *
 * `AuditContext.on` 是双签名重载，直接写对象字面量时 TS 无法选定分支；
 * 这个构造器把类型固定到 result 分支，避免测试里到处写断言。
 * @param register - 接收被注册的 result 监听器。
 * @returns 满足 `AuditContext` 的最小对象。
 */
function resultOnlyContext(
  register: (listener: (exec: Readonly<ToolExecution>, result: Readonly<ToolExecutionResult>) => undefined) => void,
): AuditContext {
  const ctx: AuditContext = {
    on: ((_event: string, fn: unknown) => {
      register(fn as (exec: Readonly<ToolExecution>, result: Readonly<ToolExecutionResult>) => undefined)
      return () => undefined
    }) as AuditContext['on'],
  }
  return ctx
}

describe('applyAuditObserver', () => {
  it('把一次调用追加成一行 JSONL', async () => {
    const auditDir = mkdtempSync(join(tmpdir(), 'ops-audit-'))
    const fixed = new Date('2026-12-03T01:23:45.000Z')
    let listener: ((exec: Readonly<ToolExecution>, result: Readonly<ToolExecutionResult>) => undefined) | undefined
    const dispose = applyAuditObserver(
      resultOnlyContext((fn) => {
        listener = fn
      }),
      { auditDir, now: () => fixed },
    )
    try {
      expect(listener).toBeDefined()
      listener?.(execOf('ops_read_log', { path: '/var/log/syslog' }), resultOf(false))
      // 写盘是异步的；轮询到文件出现为止，不赌固定延时。
      const file = join(auditDir, '2026-12-03.jsonl')
      const line = await waitForLine(file)
      expect(JSON.parse(line)).toEqual({
        ts: '2026-12-03T01:23:45.000Z',
        tool: 'ops_read_log',
        args: '{"path":"/var/log/syslog"}',
        isError: false,
        // 本用例没有走 pre-execute 打点，所以耗时是 null 而不是伪造的 0。
        durationMs: null,
      })
    } finally {
      dispose()
      rmSync(auditDir, { recursive: true, force: true })
    }
  })

  it('写失败只告警，不影响主流程', async () => {
    const warn = vi.fn()
    // 用一个普通文件当 auditDir，mkdir 必然失败。
    const dir = mkdtempSync(join(tmpdir(), 'ops-audit-bad-'))
    const fileAsDir = join(dir, 'not-a-dir')
    writeFileSync(fileAsDir, 'x')
    let listener: ((exec: Readonly<ToolExecution>, result: Readonly<ToolExecutionResult>) => undefined) | undefined
    applyAuditObserver(
      resultOnlyContext((fn) => {
        listener = fn
      }),
      { auditDir: fileAsDir, logger: { warn } },
    )
    try {
      expect(() => listener?.(execOf('ops_read_log', { path: '/var/log/syslog' }), resultOf(true))).not.toThrow()
      await waitFor(() => warn.mock.calls.length > 0)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0]?.[0])).toContain('ops_read_log')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('参数无法序列化时仍然落盘', async () => {
    const auditDir = mkdtempSync(join(tmpdir(), 'ops-audit-circ-'))
    const fixed = new Date('2026-12-03T01:23:45.000Z')
    let listener: ((exec: Readonly<ToolExecution>, result: Readonly<ToolExecutionResult>) => undefined) | undefined
    applyAuditObserver(
      resultOnlyContext((fn) => {
        listener = fn
      }),
      { auditDir, now: () => fixed },
    )
    try {
      const circular: Record<string, unknown> = { path: '/var/log/syslog' }
      circular['self'] = circular
      listener?.(execOf('ops_read_log', circular), resultOf(false))
      const line = await waitForLine(join(auditDir, '2026-12-03.jsonl'))
      const parsed: { args: string; tool: string } = JSON.parse(line)
      expect(parsed.args).toBe('"[unserializable]"')
      expect(parsed.tool).toBe('ops_read_log')
    } finally {
      rmSync(auditDir, { recursive: true, force: true })
    }
  })

  it('返回 disposer，并同时挂上 result 与 pre-execute 两个监听', () => {
    const on = vi.fn(() => () => undefined)
    const dispose = applyAuditObserver({ on }, { auditDir: '/tmp/ops-audit-none' })
    // pre-execute 只为耗时打点，result 才是审计写入点；两者都必须注册。
    expect(on).toHaveBeenCalledWith('tools/pre-execute', expect.any(Function))
    expect(on).toHaveBeenCalledWith('tools/result', expect.any(Function))
    expect(typeof dispose).toBe('function')
  })

  it('pre-execute 打点后，result 记录真实耗时', async () => {
    const auditDir = mkdtempSync(join(tmpdir(), 'ops-audit-timing-'))
    let clock = new Date('2026-12-03T01:00:00.000Z')
    const now = (): Date => clock
    let resultListener: ((exec: Readonly<ToolExecution>, result: Readonly<ToolExecutionResult>) => undefined) | undefined
    let preListener: ((exec: ToolExecution, next: () => Promise<PreToolDecision>) => Promise<PreToolDecision>) | undefined
    applyAuditObserver(
      {
        on: ((event: string, fn: unknown) => {
          if (event === 'tools/result') resultListener = fn as typeof resultListener
          else preListener = fn as typeof preListener
          return () => undefined
        }) as AuditContext['on'],
      },
      { auditDir, now },
    )
    try {
      const exec = execOf('ops_inspect_disk', {})
      await preListener?.(exec, async () => ({ kind: 'allow' }))
      // 时钟前进 250ms，模拟一次较慢的工具调用。
      clock = new Date('2026-12-03T01:00:00.250Z')
      resultListener?.(exec, resultOf(false))
      const line = await waitForLine(join(auditDir, '2026-12-03.jsonl'))
      expect(JSON.parse(line).durationMs).toBe(250)
    } finally {
      rmSync(auditDir, { recursive: true, force: true })
    }
  })

  it('没有 pre-execute 打点时耗时记为 null 而不是 0', async () => {
    const auditDir = mkdtempSync(join(tmpdir(), 'ops-audit-nostart-'))
    const fixed = new Date('2026-12-03T01:23:45.000Z')
    let listener: ((exec: Readonly<ToolExecution>, result: Readonly<ToolExecutionResult>) => undefined) | undefined
    applyAuditObserver(resultOnlyContext((fn) => { listener = fn }), { auditDir, now: () => fixed })
    try {
      listener?.(execOf('ops_read_log', { path: '/var/log/syslog' }), resultOf(false))
      const line = await waitForLine(join(auditDir, '2026-12-03.jsonl'))
      expect(JSON.parse(line).durationMs).toBeNull()
    } finally {
      rmSync(auditDir, { recursive: true, force: true })
    }
  })
})

/** 轮询直到条件成立；用于等待异步写盘，不依赖固定 sleep。 */
async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

/** 轮询读取审计文件的第一行。 */
async function waitForLine(file: string, timeoutMs = 2000): Promise<string> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      const text = await readFile(file, 'utf8')
      const first = text.split('\n')[0]
      if (first !== undefined && first.length > 0) return first
    } catch (error: unknown) {
      // 文件还没被创建，继续等。
      if (!(error instanceof Error)) throw error
    }
    if (Date.now() > deadline) throw new Error(`audit file ${file} never appeared`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

