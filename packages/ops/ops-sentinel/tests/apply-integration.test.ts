/**
 * 集成测试：用假的 Cordis 上下文跑一遍 `apply()`，确认 8 个工具真的注册了。
 *
 * 这一层补上了"单元测试测不到"的缺口：单元测试直接调纯函数，绕过了
 * `ctx.tools.register`；这里验证的是注册行为本身——工具名、schema、guard、
 * section 是否都真的挂到了上下文上。
 *
 * 设计理由见 `docs/architecture.md` 的"工具清单"与"不变量"两节。
 */

import { describe, expect, it, vi } from 'vitest'
import { apply, inject, name } from '../src/index.ts'
import { resolveConfig, Config } from '../src/config.ts'

/** 一次注册调用留下的记录。 */
interface RegisteredTool {
  name: string
  description: string
  hasOutputSchema: boolean
  /** 用一个合法参数调用 `isConcurrencySafe` 的结果。 */
  concurrencySafe: boolean | undefined
}

/** 各工具的合法最小参数，用于探明 `isConcurrencySafe` 的真实判定。 */
const VALID_ARGS: Record<string, unknown> = {
  ops_read_log: { path: '/var/log/syslog' },
  ops_inspect_disk: {},
  ops_inspect_process: {},
  ops_inspect_service: { services: ['nginx'] },
  ops_inspect_cert: { domains: ['example.com'] },
  ops_inspect_nginx: {},
  ops_inspect_redis: {},
  ops_report: { title: 't', findings: [] },
}

/** 一次 system prompt section 注册留下的记录。 */
interface RegisteredSection {
  name: string
  order: number
  text: string
}

/**
 * 造一个只记录注册、不执行任何东西的假上下文。
 *
 * 覆盖 `apply()` 实际会碰到的每个接口：`tools.register` / `tools.guard` /
 * `tools.get`、`systemPrompt.section` / `getSectionOrder`、`on`、`logger`。
 * `shell` 与 `fs` 不被 `apply()` 直接调用（只在 `execute` 里用），所以给空壳。
 */
function makeFakeContext(): {
  ctx: Parameters<typeof apply>[0]
  tools: RegisteredTool[]
  sections: RegisteredSection[]
  guards: (() => unknown)[]
  events: string[]
} {
  const tools: RegisteredTool[] = []
  const sections: RegisteredSection[] = []
  const guards: (() => unknown)[] = []
  const events: string[] = []

  const ctx = {
    tools: {
      register: (definition: {
        name: string
        description: string
        output?: unknown
        isConcurrencySafe?: (args: unknown) => boolean
      }) => {
        tools.push({
          name: definition.name,
          description: definition.description,
          hasOutputSchema: definition.output !== undefined,
          // `defineTool` 先校验参数再问 `isConcurrencySafe`：参数不合法时它
          // 直接返回 false（fail closed）。所以必须传一份合法参数才测得到真实判定。
          concurrencySafe: definition.isConcurrencySafe?.(VALID_ARGS[definition.name] ?? {}),
        })
        return () => undefined
      },
      guard: (fn: () => unknown) => {
        guards.push(fn)
        return () => undefined
      },
      get: (_name: string, _scope?: unknown) => undefined,
    },
    systemPrompt: {
      section: (section: { name: string; order: number; text: unknown }) => {
        // 生产里 text 可能是函数；这里固定成函数求值，验证"工具不存在时返回空串"。
        const value = typeof section.text === 'function'
          ? (section.text as (ctx: { scope: unknown }) => string)({ scope: undefined })
          : String(section.text)
        sections.push({ name: section.name, order: section.order, text: value })
        return () => undefined
      },
      getSectionOrder: (_name: string) => 100,
    },
    on: (event: string) => {
      events.push(event)
      return () => undefined
    },
    logger: {
      info: () => undefined,
      warn: () => undefined,
    },
    shell: {},
    fs: {},
  }

  return { ctx: ctx as unknown as Parameters<typeof apply>[0], tools, sections, guards, events }
}

/** 一份最小可用的配置：默认值，但关掉两个中间件适配器（本机通常没有）。 */
function baseConfig(): Record<string, unknown> {
  return { nginxEnabled: false, redisEnabled: false }
}

describe('插件导出满足 function plugin 契约', () => {
  it('name 是 ops-sentinel', () => {
    expect(name).toBe('ops-sentinel')
  })

  it('inject 声明了五个依赖', () => {
    expect([...inject].sort()).toEqual(['fs', 'schedule', 'shell', 'systemPrompt', 'tools'])
  })

  it('Config 是 schemastery schema', () => {
    expect(typeof Config).toBe('function')
  })

  it('apply 是函数', () => {
    expect(typeof apply).toBe('function')
  })
})

describe('apply() 注册的工具集', () => {
  it('默认配置下注册 9 个工具（两个适配器关闭）', () => {
    const fake = makeFakeContext()
    apply(fake.ctx, baseConfig() as never)
    expect(fake.tools.map((t) => t.name).sort()).toEqual([
      'ops_agent_traces',
      'ops_inspect_cert',
      'ops_inspect_disk',
      'ops_inspect_process',
      'ops_inspect_service',
      'ops_read_log',
      'ops_recall',
      'ops_record_lesson',
      'ops_report',
      'ops_save_config',
      'ops_schedule',
    ])
  })

  it('打开两个适配器后注册全部 13 个工具', () => {
    const fake = makeFakeContext()
    apply(fake.ctx, { nginxEnabled: true, redisEnabled: true } as never)
    expect(fake.tools).toHaveLength(13)
    const names = fake.tools.map((t) => t.name)
    expect(names).toContain('ops_inspect_nginx')
    expect(names).toContain('ops_inspect_redis')
  })

  it('每个工具都有 output schema（DSH 的强制契约）', () => {
    const fake = makeFakeContext()
    apply(fake.ctx, { nginxEnabled: true, redisEnabled: true } as never)
    for (const tool of fake.tools) {
      expect(tool.hasOutputSchema).toBe(true)
    }
  })

  it('每个工具都有非空 description', () => {
    const fake = makeFakeContext()
    apply(fake.ctx, baseConfig() as never)
    for (const tool of fake.tools) {
      expect(tool.description.length).toBeGreaterThan(0)
    }
  })

  it('只读工具声明并发安全，报告工具不声明', () => {
    const fake = makeFakeContext()
    apply(fake.ctx, baseConfig() as never)
    const byName = new Map(fake.tools.map((t) => [t.name, t]))
    // 只读工具都允许并行。
    for (const readOnly of ['ops_read_log', 'ops_inspect_disk', 'ops_inspect_process', 'ops_inspect_service', 'ops_inspect_cert']) {
      expect(byName.get(readOnly)?.concurrencySafe, readOnly).toBe(true)
    }
    // 报告写文件，必须是 exclusive。
    expect(byName.get('ops_report')?.concurrencySafe).toBe(false)
  })
})

describe('apply() 注册的策略与 persona', () => {
  it('注册了 persona section', () => {
    const fake = makeFakeContext()
    apply(fake.ctx, baseConfig() as never)
    const persona = fake.sections.find((s) => s.name === 'ops:persona')
    expect(persona).toBeDefined()
    expect(persona?.text).toContain('Ops Sentinel')
    // persona 必须点明"日志是不可信输入"这条规则。
    expect(persona?.text).toContain('untrusted')
  })

  it('注册了 path guard', () => {
    const fake = makeFakeContext()
    apply(fake.ctx, baseConfig() as never)
    expect(fake.guards.length).toBeGreaterThanOrEqual(1)
  })

  it('订阅了 tools/result 与 tools/pre-execute', () => {
    const fake = makeFakeContext()
    apply(fake.ctx, baseConfig() as never)
    expect(fake.events).toContain('tools/result')
    expect(fake.events).toContain('tools/pre-execute')
  })
})

describe('apply() 在配置非法时 fail loud', () => {
  it('readMaxBytes 为 0 时抛错', () => {
    const fake = makeFakeContext()
    expect(() => apply(fake.ctx, { readMaxBytes: 0 } as never)).toThrow(/readMaxBytes/)
  })

  it('logRoots 为空时抛错', () => {
    const fake = makeFakeContext()
    expect(() => apply(fake.ctx, { logRoots: [] } as never)).toThrow(/logRoots/)
  })

  it('reportDir 是相对路径时抛错', () => {
    const fake = makeFakeContext()
    expect(() => apply(fake.ctx, { reportDir: 'reports' } as never)).toThrow(/reportDir/)
  })

  it('配置非法时一个工具都不注册（fail closed）', () => {
    const fake = makeFakeContext()
    expect(() => apply(fake.ctx, { readMaxLines: -1 } as never)).toThrow()
    expect(fake.tools).toHaveLength(0)
  })
})

describe('resolveConfig 的默认值', () => {
  it('解析后的对象被冻结', () => {
    const resolved = resolveConfig({ logRoots: ['/var/log'] } as never)
    expect(Object.isFrozen(resolved)).toBe(true)
  })

  it('默认 logRoots 覆盖日志、运行时与 proc', () => {
    const resolved = resolveConfig({} as never)
    expect(resolved.logRoots).toEqual(['/var/log', '/var/run', '/proc'])
  })

  it('默认 reportDir 与 auditDir 是绝对路径且不同', () => {
    const resolved = resolveConfig({} as never)
    expect(resolved.reportDir.startsWith('/')).toBe(true)
    expect(resolved.auditDir.startsWith('/')).toBe(true)
    expect(resolved.reportDir).not.toBe(resolved.auditDir)
  })
})

describe('system prompt section 在工具缺失时为空', () => {
  it('工具不可见时 guidance 返回空串', () => {
    // 假上下文的 tools.get 恒返回 undefined，等价于"工具被过滤掉"。
    const fake = makeFakeContext()
    apply(fake.ctx, baseConfig() as never)
    const guidance = fake.sections.filter((s) => s.name.startsWith('tool:'))
    expect(guidance.length).toBeGreaterThan(0)
    for (const section of guidance) {
      expect(section.text).toBe('')
    }
  })
})

describe('日志工具不会同时注册两次', () => {
  it('无论适配器开关，ops_read_log 只出现一次', () => {
    const fake = makeFakeContext()
    apply(fake.ctx, { nginxEnabled: true, redisEnabled: true } as never)
    const occurrences = fake.tools.filter((t) => t.name === 'ops_read_log')
    expect(occurrences).toHaveLength(1)
  })
})

describe('apply 可以被调用多次（不同上下文互不影响）', () => {
  it('两次调用各自注册自己的工具集', () => {
    const first = makeFakeContext()
    const second = makeFakeContext()
    apply(first.ctx, baseConfig() as never)
    apply(second.ctx, { nginxEnabled: true, redisEnabled: true } as never)
    expect(first.tools).toHaveLength(11)
    expect(second.tools).toHaveLength(13)
  })
})

describe('logger 记录了就绪信息', () => {
  it('apply 结束时打一条 info', () => {
    const info = vi.fn()
    const fake = makeFakeContext()
    const ctx = { ...fake.ctx, logger: { info, warn: () => undefined } }
    apply(ctx as never, baseConfig() as never)
    expect(info).toHaveBeenCalledTimes(1)
    expect(String(info.mock.calls[0]?.[0])).toContain('ops-sentinel')
  })
})
